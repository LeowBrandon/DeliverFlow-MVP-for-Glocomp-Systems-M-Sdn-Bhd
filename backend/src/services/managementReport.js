import {costReport} from './costReport.js';
import { createHash } from 'node:crypto';
import { check } from '../errors.js';
import { bodyObject, date, text } from '../validation.js';
import {completedRequestSql} from './batches.js';
import {outsourcingReport} from './outsourcingReport.js';
import {deliveryPerformance} from './deliveryPerformance.js';

export function reportPeriod(input) {
  bodyObject(input, ['from', 'to', 'region']);
  const from = date(input.from), to = date(input.to);
  const days = (Date.parse(to) - Date.parse(from)) / 86400000 + 1;
  check(days >= 1 && days <= 366, 400, 'Choose an inclusive period of 1–366 days');
  const region = input.region === undefined ? null : text(input.region, 'Destination region', 100, false);
  return region ? { from, to, region } : { from, to };
}

// One statement gives a consistent snapshot. EXISTS avoids counting a request
// more than once when it has historical cancelled schedules.
export const REPORT_SQL = `WITH regional_requests AS (
 SELECT * FROM delivery_requests WHERE $4::text IS NULL OR lower(destination_region)=lower($4)
), scoped AS (
  SELECT r.status, r.requested_date, r.estimated_cost_rm,
    r.status IN ('PENDING','APPROVED') AS eligible,
    ${completedRequestSql('r')} AS completed,
    EXISTS (SELECT 1 FROM delivery_schedules s WHERE s.delivery_request_id=r.id AND s.status<>'CANCELLED') AS scheduled
  FROM regional_requests r WHERE r.requested_date BETWEEN $1::date AND $2::date
), schedule_rows AS (
 SELECT s.id::text AS schedule_id,r.id::text AS request_id,b.batch_number,b.do_number,
 r.customer_name,r.delivery_address,r.destination_region,r.delivery_zone,r.so_number,r.po_number,r.po_numbers,r.status AS request_status,
 to_char(s.scheduled_start AT TIME ZONE 'Asia/Kuala_Lumpur','YYYY-MM-DD HH24:MI') AS scheduled_myt,
 to_char(s.scheduled_end AT TIME ZONE 'Asia/Kuala_Lumpur','YYYY-MM-DD HH24:MI') AS scheduled_end_myt,
 s.scheduled_end < $5::timestamptz AS past_end,
 EXISTS (SELECT 1 FROM pod_submissions p WHERE p.schedule_id=s.id AND p.outcome='COMPLETED') AS has_successful_pod,
 s.trip_id::text, v.id::text AS vehicle_id, d.id::text AS driver_id, v.plate_number, d.full_name AS driver_name,
 trip_state.completed AS trip_completed,
 s.status,s.transport_mode,s.provider_name,a.details->>'external_kind' AS external_kind,
 a.details->>'outsourcing_reason_category' AS reason_category,a.details->>'outsourcing_reason' AS outsourcing_reason
 FROM delivery_schedules s JOIN regional_requests r ON r.id=s.delivery_request_id
 LEFT JOIN delivery_trips trip ON trip.id=s.trip_id
 LEFT JOIN vehicles v ON v.id=coalesce(trip.vehicle_id,s.vehicle_id)
 LEFT JOIN app_users d ON d.id=coalesce(trip.driver_id,s.driver_id)
 LEFT JOIN LATERAL (
   SELECT bool_and(stop.status='COMPLETED') AS completed
   FROM delivery_schedules stop JOIN delivery_requests parent ON parent.id=stop.delivery_request_id
   WHERE stop.trip_id=trip.id AND stop.status<>'CANCELLED' AND parent.status='APPROVED'
 ) trip_state ON trip.id IS NOT NULL
 LEFT JOIN delivery_batches b ON b.id=s.batch_id
 LEFT JOIN logistics_allocations a ON a.schedule_id=s.id AND a.status='CONFIRMED'
 WHERE s.scheduled_start >= ($1::date::timestamp AT TIME ZONE 'Asia/Kuala_Lumpur')
 AND s.scheduled_start < (($2::date+1)::timestamp AT TIME ZONE 'Asia/Kuala_Lumpur')
 ORDER BY s.scheduled_start,s.id LIMIT 10001
), unscheduled AS (
 SELECT r.id::text AS request_id, b.batch_number, b.do_number, r.customer_name, r.destination_region,
 to_char(coalesce(b.requested_date,r.requested_date),'YYYY-MM-DD') AS requested_date
 FROM regional_requests r LEFT JOIN delivery_batches b ON b.delivery_request_id=r.id
 WHERE r.status='APPROVED' AND (b.id IS NULL OR b.status='OPEN')
 AND coalesce(b.requested_date,r.requested_date) BETWEEN $1::date AND $2::date
 AND NOT EXISTS (
   SELECT 1 FROM delivery_schedules s WHERE s.delivery_request_id=r.id
   AND s.batch_id IS NOT DISTINCT FROM b.id AND s.status<>'CANCELLED'
 )
 ORDER BY r.id,b.batch_number LIMIT 10001
), cost_requests AS (
 SELECT r.id::text AS request_id,r.customer_name,r.so_number,r.po_number,r.po_numbers,r.status,
 to_char(r.requested_date,'YYYY-MM-DD') AS requested_date,r.estimated_cost_rm::text AS estimated_cost_rm,
 r.status IN ('PENDING','APPROVED') AS eligible,${completedRequestSql('r')} AS completed
 FROM regional_requests r WHERE r.requested_date BETWEEN $1::date AND $2::date
 AND (r.status IN ('PENDING','APPROVED') OR EXISTS(SELECT 1 FROM delivery_schedules s JOIN delivery_actual_costs c ON c.schedule_id=s.id WHERE s.delivery_request_id=r.id))
 ORDER BY r.id LIMIT 10001
), cost_attempts AS (
 SELECT s.id::text AS schedule_id,s.delivery_request_id::text AS request_id,b.do_number,b.batch_number,s.status,s.transport_mode,s.provider_name,
 to_char(s.scheduled_start AT TIME ZONE 'Asia/Kuala_Lumpur','YYYY-MM-DD HH24:MI') AS scheduled_myt,
 c.actual_cost_rm::text AS actual_cost_rm,c.invoice_reference,c.notes,c.version,c.updated_at,c.updated_by::text AS updated_by,u.full_name AS recorder_name
 FROM delivery_schedules s JOIN cost_requests r ON r.request_id=s.delivery_request_id::text
 LEFT JOIN delivery_batches b ON b.id=s.batch_id LEFT JOIN delivery_actual_costs c ON c.schedule_id=s.id LEFT JOIN app_users u ON u.id=c.updated_by
 ORDER BY s.id LIMIT 10001
)
SELECT COUNT(*)::text AS total_requests,
 COUNT(*) FILTER (WHERE eligible)::text AS eligible_requests,
 COUNT(*) FILTER (WHERE eligible AND completed)::text AS completed_requests,
 COUNT(*) FILTER (WHERE eligible AND NOT completed)::text AS outstanding_requests,
 COUNT(*) FILTER (WHERE status='PENDING')::text AS pending_approval,
 COUNT(*) FILTER (WHERE status='APPROVED' AND NOT scheduled)::text AS approved_unscheduled,
 COUNT(*) FILTER (WHERE eligible AND NOT completed AND requested_date<$3::date)::text AS past_due_requests,
 COUNT(*) FILTER (WHERE eligible AND estimated_cost_rm IS NULL)::text AS missing_estimates,
 SUM(estimated_cost_rm) FILTER (WHERE eligible)::text AS estimated_cost_rm,
 COUNT(*) FILTER (WHERE status='DRAFT')::text AS draft_requests,
 COUNT(*) FILTER (WHERE status='REJECTED')::text AS rejected_requests,
 COUNT(*) FILTER (WHERE status='CANCELLED')::text AS cancelled_requests,
 (SELECT coalesce(jsonb_agg(to_jsonb(sr) ORDER BY scheduled_myt,schedule_id),'[]'::jsonb) FROM schedule_rows sr) AS outsourcing_rows,
 (SELECT coalesce(jsonb_agg(to_jsonb(u) ORDER BY request_id,batch_number),'[]'::jsonb) FROM unscheduled u) AS unscheduled_rows,
 (SELECT coalesce(jsonb_agg(to_jsonb(cr) ORDER BY request_id),'[]'::jsonb) FROM cost_requests cr) AS cost_request_rows,
 (SELECT coalesce(jsonb_agg(to_jsonb(ca) ORDER BY schedule_id),'[]'::jsonb) FROM cost_attempts ca) AS cost_attempt_rows
FROM scoped`;

const definitions = [
  ['total_requests', 'All requests', 'requests', 'All requests whose requested delivery date falls in the selected period.'],
  ['eligible_requests', 'Eligible deliveries', 'requests', 'Requests currently PENDING or APPROVED. Excludes drafts, rejected and cancelled requests.'],
  ['completed_requests', 'Recorded completions', 'requests', 'Eligible requests with all planned batches completed; legacy requests use their recorded completion.'],
  ['outstanding_requests', 'Outstanding deliveries', 'requests', 'Eligible requests not yet fully completed across all planned batches. May include future deliveries.'],
  ['completion_rate', 'Recorded completion rate', '%', 'Recorded completions divided by eligible deliveries. Not an on-time delivery rate.'],
  ['pending_approval', 'Awaiting approval', 'requests', 'Requests with current PENDING status.'],
  ['approved_unscheduled', 'Approved without a schedule', 'requests', 'Approved requests with no non-cancelled schedule.'],
  ['past_due_requests', 'Past requested date', 'requests', 'Eligible, uncompleted requests with a requested date before today in Malaysia. Not proof of a delivery delay.'],
  ['estimated_cost_rm', 'Known estimated cost', 'RM', 'Sum of recorded estimates for eligible requests. A partial total when estimates are missing. Not actual expenditure.'],
  ['missing_estimates', 'Missing estimates', 'requests', 'Eligible requests without a recorded cost estimate.'],
  ['draft_requests', 'Draft requests', 'requests', 'Excluded from eligible deliveries.'],
  ['rejected_requests', 'Rejected requests', 'requests', 'Excluded from eligible deliveries.'],
  ['cancelled_requests', 'Cancelled requests', 'requests', 'Excluded from eligible deliveries.'],
];

export async function managementReport(db, period, now = new Date()) {
  const today = new Date(+now + 8 * 3600000).toISOString().slice(0, 10);
  const row = (await db.query(REPORT_SQL, [period.from, period.to, today, period.region??null, now.toISOString()])).rows[0];
  const values = {};
  check((row.outsourcing_rows??[]).length<=10000,422,'More than 10,000 schedule records. Choose a shorter reporting period.');
  check((row.unscheduled_rows??[]).length<=10000,422,'More than 10,000 unscheduled deliveries. Choose a shorter reporting period.');
  const {performance, scheduleRows}=deliveryPerformance(row.outsourcing_rows??[],row.unscheduled_rows??[]);
  const outsourcing=outsourcingReport(scheduleRows);
  check((row.cost_request_rows??[]).length<=10000&&(row.cost_attempt_rows??[]).length<=10000,422,'More than 10,000 cost requests or attempts. Choose a shorter reporting period.');
  const costs=costReport(row.cost_request_rows??[],row.cost_attempt_rows??[]);
  for (const [key] of definitions) {
    if (key === 'completion_rate') continue;
    values[key] = key === 'estimated_cost_rm' ? row[key] : Number(row[key]);
    if (key !== 'estimated_cost_rm') check(Number.isSafeInteger(values[key]) && values[key] >= 0, 500, 'Invalid aggregate');
  }
  values.completion_rate = values.eligible_requests === 0 ? null : Math.round(values.completed_requests * 1000 / values.eligible_requests) / 10;
  const report = {
    version: 'management-report-v3', period, timezone: 'Asia/Kuala_Lumpur', as_of_date: today,
    outsourcing,costs,performance,
    metrics: definitions.map(([id, label, unit, definition]) => ({ id, label, value: values[id], unit, definition })),
    limitations: [
      'Current recorded state for the requested-date cohort, not a historical end-of-period snapshot.',
      'Completion figures use recorded schedule status. Confirm driver completion data quality before using the recorded completion rate.',
      'Request metrics use requested delivery dates; outsourcing analysis uses scheduled start dates. These denominators differ.',
      'Outsourcing reflects current recorded arrangements, not actual spending or carrier performance. Weekly / monthly groups include only dates inside the selected period; gaps mean no valid arrangements.',
      'Actual costs are manually recorded RM amounts, not verified payments. Missing costs remain unknown; explicitly recorded zero is distinct. Shared-trip costs must be allocated per delivery and not repeated as a full trip charge.',
      costs.basis,
      costs.comparison_basis,
      'Recorded costs on cancelled/rejected/draft parent requests are shown separately and excluded from the eligible-request cost comparison. Cancelled attempts on eligible requests remain included.',
      'Past requested date is a review flag. It does not establish a cause or prove a delivery was late.',
      performance.basis,
      performance.resource_basis,
      'Past scheduled end — completion pending confirmation: approved open schedules past their scheduled end. Goods may already have arrived while POD is pending; this is not proof of late delivery or an actual late-delivery rate. POD coverage counts successful POD records on completed schedules.',
    ],
  };
  report.metrics.push({id:'outsourced_arrangements',label:'Outsourced arrangements',value:outsourcing.outsourced,unit:'arrangements',definition:outsourcing.basis},
    {id:'outsourcing_rate',label:'Outsourcing rate',value:outsourcing.rate,unit:'%',definition:outsourcing.definition});
  report.snapshot_id = createHash('sha256').update(JSON.stringify(report)).digest('hex');
  report.generated_at = now.toISOString();
  return report;
}
