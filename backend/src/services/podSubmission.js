import { check } from '../errors.js';
import { transaction } from './deliveries.js';
import {podAccess} from './podAccess.js';
import { bodyObject, scalarId, number, text } from '../validation.js';
import { SCHEDULING_LOCK } from './trips.js';
import {completedRequestSql} from './batches.js';
import {audit} from './configuration.js';
import {notifyStatus} from './statusNotifications.js';

// The delivery details a driver sees on the POD page. Costs and configuration are excluded.
async function readDelivery(pool,scheduleId,driverId=null) {
  const row = (await pool.query(`SELECT s.id AS schedule_id, s.status, s.scheduled_start, s.scheduled_end,
      coalesce(v.plate_number,s.provider_name) AS plate_number, v.vehicle_type,
      r.id AS request_id, r.so_number, r.po_number, r.po_numbers, r.customer_name, r.delivery_address, r.delivery_zone,
      r.customer_contact_name, r.customer_contact_phone,
      r.delivery_type, to_char(r.requested_date,'YYYY-MM-DD') AS requested_date,
      r.preferred_run, r.priority, r.urgency,
      r.project_details,r.shipment_size, coalesce(b.weight_kg,r.shipment_weight_kg) AS shipment_weight_kg, r.requirements,
      b.id AS batch_id,b.batch_number,b.do_number,b.packages
    FROM delivery_schedules s
    JOIN delivery_requests r ON r.id=s.delivery_request_id
    LEFT JOIN vehicles v ON v.id=s.vehicle_id
    LEFT JOIN delivery_batches b ON b.id=s.batch_id
    WHERE s.id=$1 AND ($2::bigint IS NULL OR s.driver_id=$2)`, [scheduleId,driverId])).rows[0];
  const reasons = (await pool.query('SELECT id,code,label,requires_remarks FROM delivery_failure_reasons WHERE is_active=TRUE ORDER BY sort_order,id')).rows;
  check(row,404,'Delivery not found');
  const media=(await pool.query('SELECT id,media_kind,mime_type,byte_size,pod_submission_id FROM pod_photos WHERE schedule_id=$1 ORDER BY id',[scheduleId])).rows;
  return {delivery: row, failure_reasons: reasons,media};
}

// Final submission. The POD rows and the schedule status change happen in one
// transaction, so the records can never disagree about what happened.
export const submitPod=(pool,secret,body)=>submitWithin(pool,{secret},body);
export const submitPodForSchedule=(pool,scheduleId,session,body)=>submitWithin(pool,{scheduleId,session},body);
export const submitCarrierPod=(pool,actor,scheduleId,body)=>submitWithin(pool,{scheduleId,staff:actor},body);
export async function podViewForStaff(pool,scheduleId,staff) {
  const {schedule}=await podAccess(pool,{scheduleId,staff});
  return readDelivery(pool,schedule.id);
}
export async function podView(pool,secret) {
  const {schedule,expiresAt}=await podAccess(pool,{secret});
  return {...await readDelivery(pool,schedule.id),expires_at:expiresAt};
}
export async function podViewForSchedule(pool,scheduleId,session) {
  const {schedule}=await podAccess(pool,{scheduleId,session});
  return readDelivery(pool,schedule.id,session.driver_id);
}
async function submitWithin(pool, access, body) {
  bodyObject(body, ['outcome','notes','recipient_name','latitude','longitude','gps_accuracy_m','failure_reason_id']);
  const outcome = body?.outcome;
  check(['COMPLETED', 'CANCELLED'].includes(outcome), 400, 'outcome must be COMPLETED or CANCELLED');
  const notes = text(body.notes, 'notes', 2000, false);
  const recipient = text(body.recipient_name, 'recipient_name', 150, false);
  const latitude = body.latitude ?? null;
  const longitude = body.longitude ?? null;
  const accuracy = body.gps_accuracy_m ?? null;
  check((latitude === null) === (longitude === null), 400, 'Latitude and longitude must be supplied together');
  if (latitude !== null) { number(latitude,'latitude',-90,90,6); number(longitude,'longitude',-180,180,6); }
  if (accuracy !== null) { check(latitude !== null,400,'GPS accuracy needs coordinates'); number(accuracy,'gps_accuracy_m',0,999999.99); }
  if (outcome === 'CANCELLED') check(body.failure_reason_id != null, 400, 'A failed attempt needs a reason');
  const reasonId = outcome === 'CANCELLED' ? scalarId(body.failure_reason_id) : null;

  return transaction(pool, async db => {
    await db.query('SELECT pg_advisory_xact_lock($1)', [SCHEDULING_LOCK]);
    const {schedule,linkId}=await podAccess(db,access,{lock:true});
    check(['PLANNED','IN_PROGRESS'].includes(schedule.status),409,'This attempt is already closed');
    if(outcome==='COMPLETED') check((await db.query("SELECT 1 FROM pod_photos WHERE schedule_id=$1 AND pod_submission_id IS NULL AND media_kind='PHOTO' AND mime_type IN ('image/jpeg','image/png') AND byte_size>0 LIMIT 1",[schedule.id])).rowCount,422,'Upload at least one POD photo before completing this delivery');
    let failureReason;
    if (outcome === 'CANCELLED') {
      const reason = (await db.query('SELECT * FROM delivery_failure_reasons WHERE id=$1 AND is_active=TRUE FOR SHARE',[reasonId])).rows[0];
      check(reason,400,'Choose an active failure reason');
      check(!reason.requires_remarks || notes,400,'This failure reason requires remarks');
      failureReason=reason.label;
    }

    const order=(await db.query('SELECT id,requested_by,so_number,po_number,po_numbers,status FROM delivery_requests WHERE id=$1 FOR SHARE',[schedule.delivery_request_id])).rows[0];
    if(access.staff)check(order?.status==='APPROVED',409,'Carrier completion cannot bypass request approval');
    const snapshot={request_id:order.id,request_number:'DF-'+String(order.id).padStart(4,'0'),so_number:order.so_number,po_number:order.po_number,po_numbers:order.po_numbers};
    if(schedule.batch_id){const b=(await db.query('SELECT * FROM delivery_batches WHERE id=$1',[schedule.batch_id])).rows[0];Object.assign(snapshot,{batch_id:b.id,batch_number:b.batch_number,do_number:b.do_number,weight_kg:b.weight_kg,packages:b.packages});}
    const submission = (await db.query(`INSERT INTO pod_submissions
      (schedule_id,pod_link_id,driver_id,outcome,latitude,longitude,gps_accuracy_m,gps_captured_at,recipient_name,notes,order_snapshot)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id,outcome,submitted_at`,
      [schedule.id, linkId, access.staff?null:schedule.driver_id, outcome, latitude, longitude, accuracy,
        latitude == null ? null : new Date().toISOString(), recipient, notes,JSON.stringify(snapshot)])).rows[0];

    if (outcome === 'CANCELLED') {
      await db.query('INSERT INTO pod_failure_records(pod_submission_id,failure_reason_id,remarks) VALUES ($1,$2,$3)',
        [submission.id, reasonId, notes]);
    }

    // Media uploaded during the session now belongs to this closed attempt.
    await db.query('UPDATE pod_photos SET pod_submission_id=$2 WHERE schedule_id=$1 AND pod_submission_id IS NULL', [schedule.id, submission.id]);
    if(access.staff) {
      const confirmed=(await db.query('INSERT INTO carrier_pod_confirmations(schedule_id,pod_submission_id,confirmed_by,remarks) VALUES($1,$2,$3,$4) RETURNING *',[schedule.id,submission.id,access.staff.id,notes])).rows[0];
      await audit(db,access.staff,'carrier_pod_confirmation',String(schedule.id),null,{...confirmed,outcome});
    }
    const status = outcome === 'COMPLETED' ? 'COMPLETED' : 'CANCELLED';
    await db.query('UPDATE delivery_schedules SET status=$2 WHERE id=$1', [schedule.id, status]);
    // The link is consumed only here, on final submission.
    if(linkId) await db.query('UPDATE pod_links SET used_at=NOW() WHERE id=$1', [linkId]);
    await db.query('UPDATE pod_links SET revoked_at=NOW() WHERE schedule_id=$1 AND id IS DISTINCT FROM $2::bigint AND used_at IS NULL AND revoked_at IS NULL',[schedule.id,linkId]);
    if(outcome==='COMPLETED') {
      const complete=(await db.query(`SELECT ${completedRequestSql('r')} AS complete FROM delivery_requests r WHERE r.id=$1`,[order.id])).rows[0].complete;
      const notice=schedule.batch_id?{...snapshot,fulfilment_status:complete?'COMPLETED':'PARTIALLY_COMPLETED'}:snapshot;
      await db.query('INSERT INTO completion_notifications(recipient_id,delivery_request_id,pod_submission_id,order_snapshot) VALUES($1,$2,$3,$4)',[order.requested_by,order.id,submission.id,JSON.stringify(notice)]);
    }else{
      const logistics=(await db.query("SELECT id FROM app_users WHERE role='LOGISTICS' AND is_active ORDER BY id")).rows;
      await notifyStatus(db,[order.requested_by,...logistics.map(user=>user.id)],order.id,
        `delivery-failure:${submission.id}`,'DELIVERY_FAILED',snapshot,{
          schedule_id:schedule.id,pod_submission_id:submission.id,failure_reason:failureReason,remarks:notes,
          message:'Delivery attempt failed. Logistics will review the booking and arrange follow-up.',
        });
    }
    // The delivery request stays APPROVED so logistics can book a retry.
    return {submission_id: submission.id, schedule_id: schedule.id, schedule_status: status, outcome,order_snapshot:snapshot};
  });
}
