import { createHash } from 'node:crypto';
import { check } from '../errors.js';
import { bodyObject, date } from '../validation.js';
import {completedRequestSql} from './batches.js';

export function reportPeriod(input) {
  bodyObject(input, ['from', 'to']);
  const from = date(input.from), to = date(input.to);
  const days = (Date.parse(to) - Date.parse(from)) / 86400000 + 1;
  check(days >= 1 && days <= 366, 400, 'Choose an inclusive period of 1–366 days');
  return { from, to };
}

// One statement gives a consistent snapshot. EXISTS avoids counting a request
// more than once when it has historical cancelled schedules.
export const REPORT_SQL = `WITH scoped AS (
  SELECT r.status, r.requested_date, r.estimated_cost_rm,
    r.status IN ('PENDING','APPROVED') AS eligible,
    ${completedRequestSql('r')} AS completed,
    EXISTS (SELECT 1 FROM delivery_schedules s WHERE s.delivery_request_id=r.id AND s.status<>'CANCELLED') AS scheduled
  FROM delivery_requests r WHERE r.requested_date BETWEEN $1::date AND $2::date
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
 (SELECT count(*)::text FROM scanned_documents WHERE status='reviewed' AND NULLIF(reviewed_fields->>'document_date','')::date BETWEEN $1::date AND $2::date) AS reviewed_scanned_forms,
 (SELECT count(*)::text FROM scanned_documents WHERE status='reviewed' AND NULLIF(reviewed_fields->>'document_date','')::date BETWEEN $1::date AND $2::date AND COALESCE(reviewed_fields->>'amount_rm','')='') AS scanned_forms_missing_amount
FROM scoped`;

const definitions = [
  ['total_requests', 'All requests', 'requests', 'All requests whose requested delivery date falls in the selected period.'],
  ['eligible_requests', 'Eligible deliveries', 'requests', 'Requests currently PENDING or APPROVED. Excludes drafts, rejected and cancelled requests.'],
  ['completed_requests', 'Recorded completions', 'requests', 'Eligible requests with all planned batches completed; legacy requests use their recorded completion.'],
  ['outstanding_requests', 'Outstanding deliveries', 'requests', 'Eligible requests without a COMPLETED schedule. May include future deliveries.'],
  ['completion_rate', 'Recorded completion rate', '%', 'Recorded completions divided by eligible deliveries. Not an on-time delivery rate.'],
  ['pending_approval', 'Awaiting approval', 'requests', 'Requests with current PENDING status.'],
  ['approved_unscheduled', 'Approved without a schedule', 'requests', 'Approved requests with no non-cancelled schedule.'],
  ['past_due_requests', 'Past requested date', 'requests', 'Eligible, uncompleted requests with a requested date before today in Malaysia. Not proof of a delivery delay.'],
  ['estimated_cost_rm', 'Known estimated cost', 'RM', 'Sum of recorded estimates for eligible requests. A partial total when estimates are missing. Not actual expenditure.'],
  ['missing_estimates', 'Missing estimates', 'requests', 'Eligible requests without a recorded cost estimate.'],
  ['draft_requests', 'Draft requests', 'requests', 'Excluded from eligible deliveries.'],
  ['rejected_requests', 'Rejected requests', 'requests', 'Excluded from eligible deliveries.'],
  ['reviewed_scanned_forms', 'Reviewed scanned forms', 'forms', 'Human-confirmed DO/SO/PO documents dated in this period. Form counts are separate from delivery requests and can refer to the same job.'],
  ['scanned_forms_missing_amount', 'Reviewed forms without amounts', 'forms', 'Human-confirmed forms dated in this period with no recorded amount. Not a delivery cost estimate or actual expenditure.'],
  ['cancelled_requests', 'Cancelled requests', 'requests', 'Excluded from eligible deliveries.'],
];

export async function managementReport(db, period, now = new Date()) {
  const today = new Date(+now + 8 * 3600000).toISOString().slice(0, 10);
  const row = (await db.query(REPORT_SQL, [period.from, period.to, today])).rows[0];
  const values = {};
  for (const [key] of definitions) {
    if (key === 'completion_rate') continue;
    values[key] = key === 'estimated_cost_rm' ? row[key] : Number(row[key] ?? (['reviewed_scanned_forms','scanned_forms_missing_amount'].includes(key)?0:NaN));
    if (key !== 'estimated_cost_rm') check(Number.isSafeInteger(values[key]) && values[key] >= 0, 500, 'Invalid aggregate');
  }
  values.completion_rate = values.eligible_requests === 0 ? null : Math.round(values.completed_requests * 1000 / values.eligible_requests) / 10;
  const report = {
    version: 'management-report-v2-forms', period, timezone: 'Asia/Kuala_Lumpur', as_of_date: today,
    metrics: definitions.map(([id, label, unit, definition]) => ({ id, label, value: values[id], unit, definition })),
    limitations: [
      'Current recorded state for the requested-date cohort, not a historical end-of-period snapshot.',
      'Completion figures use recorded schedule status. Confirm driver completion data quality before using the recorded completion rate.',
      'This report does not measure actual spending, carrier performance, POD completeness or rescheduling history.',
      'Only human-reviewed scanned forms contribute to form metrics. Undated forms are excluded; linked SO/DO/PO forms may describe one delivery, so form counts must not be added to delivery counts.',
      'Past requested date is a review flag. It does not establish a cause or prove a delivery was late.',
    ],
  };
  report.snapshot_id = createHash('sha256').update(JSON.stringify(report)).digest('hex');
  report.generated_at = now.toISOString();
  return report;
}
