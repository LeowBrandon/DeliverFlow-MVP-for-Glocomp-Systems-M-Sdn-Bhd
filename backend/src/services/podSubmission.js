import { check } from '../errors.js';
import { transaction } from './deliveries.js';
import { resolveLink } from './podLinks.js';
import { SCHEDULING_LOCK } from './trips.js';
import { bodyObject, id, number, text, driverPhone } from '../validation.js';

// The delivery details a driver sees on the POD page. Costs and configuration are excluded.
async function readDelivery(pool, scheduleId) {
  const row = (await pool.query(`SELECT s.id AS schedule_id, s.status, s.scheduled_start, s.scheduled_end,
      v.plate_number, v.vehicle_type,
      r.id AS request_id, r.customer_name, r.delivery_address, r.delivery_zone,
      r.customer_contact_name, r.customer_contact_phone,
      r.delivery_type, to_char(r.requested_date,'YYYY-MM-DD') AS requested_date,
      r.preferred_run, r.priority, r.urgency,
      r.shipment_size, r.shipment_weight_kg, r.requirements
    FROM delivery_schedules s
    JOIN delivery_requests r ON r.id=s.delivery_request_id
    JOIN vehicles v ON v.id=s.vehicle_id
    WHERE s.id=$1`, [scheduleId])).rows[0];
  check(row, 404, 'Delivery not found');
  const reasons = (await pool.query('SELECT id,code,label,requires_remarks FROM delivery_failure_reasons WHERE is_active=TRUE ORDER BY sort_order,id')).rows;
  return {delivery: row, failure_reasons: reasons};
}

// Magic-link entry point: the secret resolves to one schedule.
export async function podView(pool, secret) {
  const link = await resolveLink(pool, secret);
  check(link, 404, 'Link is invalid, expired or already used');
  return {...(await readDelivery(pool, link.schedule_id)), expires_at: link.expires_at};
}

// Logged-in app entry point: the schedule comes from the session, already checked to be the driver's.
export async function podViewForSchedule(pool, scheduleId) {
  return readDelivery(pool, scheduleId);
}

// Final submission. The POD rows and the schedule status change happen in one
// transaction, so the records can never disagree about what happened.
async function submitWithin(pool, {scheduleId, linkId, driverId}, body) {
    bodyObject(body, ['outcome','notes','recipient_name','recipient_phone','latitude','longitude','gps_accuracy_m','failure_reason_id']);
  const outcome = body?.outcome;
  check(['COMPLETED', 'CANCELLED'].includes(outcome), 400, 'outcome must be COMPLETED or CANCELLED');
  const notes = text(body.notes, 'notes', 2000, false);
  const recipient = text(body.recipient_name, 'recipient_name', 150, false);
    // A completed delivery must name a reachable recipient. A failed attempt has none.
  const recipientPhone = body.recipient_phone ? driverPhone(body.recipient_phone) : null;
  if (outcome === 'COMPLETED') {
    check(recipient, 400, 'Recipient name is required');
    check(recipientPhone, 400, 'Recipient phone is required');
  }

  const latitude = body.latitude ?? null;
  const longitude = body.longitude ?? null;
  const accuracy = body.gps_accuracy_m ?? null;
  check((latitude === null) === (longitude === null), 400, 'Latitude and longitude must be supplied together');
  if (latitude !== null) { number(latitude,'latitude',-90,90,6); number(longitude,'longitude',-180,180,6); }
  if (accuracy !== null) { check(latitude !== null,400,'GPS accuracy needs coordinates'); number(accuracy,'gps_accuracy_m',0,999999.99); }
  if (outcome === 'CANCELLED') check(body.failure_reason_id != null, 400, 'A failed attempt needs a reason');
  const reasonId = outcome === 'CANCELLED' ? id(String(body.failure_reason_id)) : null;

  return transaction(pool, async db => {
    await db.query('SELECT pg_advisory_xact_lock($1)', [SCHEDULING_LOCK]);
    const schedule = (await db.query('SELECT * FROM delivery_schedules WHERE id=$1 FOR UPDATE', [scheduleId])).rows[0];
    check(schedule, 404, 'Schedule not found');
    check(!['COMPLETED', 'CANCELLED'].includes(schedule.status), 409, 'This attempt is already closed');
    if (outcome === 'CANCELLED') {
      const reason = (await db.query('SELECT * FROM delivery_failure_reasons WHERE id=$1 AND is_active=TRUE FOR SHARE',[reasonId])).rows[0];
      check(reason,400,'Choose an active failure reason');
      check(!reason.requires_remarks || notes,400,'This failure reason requires remarks');
    }

        const submission = (await db.query(`INSERT INTO pod_submissions
      (schedule_id,pod_link_id,driver_id,outcome,latitude,longitude,gps_accuracy_m,gps_captured_at,recipient_name,recipient_phone,notes)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id,outcome,submitted_at`,
      [schedule.id, linkId, schedule.driver_id, outcome, latitude, longitude, accuracy,
        latitude == null ? null : new Date().toISOString(), recipient, recipientPhone, notes])).rows[0];


    if (outcome === 'CANCELLED') {
      await db.query('INSERT INTO pod_failure_records(pod_submission_id,failure_reason_id,remarks) VALUES ($1,$2,$3)',
        [submission.id, reasonId, notes]);
    }

    // Media uploaded during the session now belongs to this closed attempt.
    await db.query('UPDATE pod_photos SET pod_submission_id=$2 WHERE schedule_id=$1 AND pod_submission_id IS NULL', [schedule.id, submission.id]);
    const status = outcome === 'COMPLETED' ? 'COMPLETED' : 'CANCELLED';
    await db.query('UPDATE delivery_schedules SET status=$2 WHERE id=$1', [schedule.id, status]);
    if (linkId) await db.query('UPDATE pod_links SET used_at=NOW() WHERE id=$1', [linkId]);
    // The delivery request stays APPROVED so logistics can book a retry.
    return {submission_id: submission.id, schedule_id: schedule.id, schedule_status: status, outcome};
  });
}

// Magic-link submission: resolve inside the transaction so a just-used link cannot slip through.
export async function submitPod(pool, secret, body) {
  const pre = await resolveLink(pool, secret);
  check(pre, 404, 'Link is invalid, expired or already used');
  return submitWithin(pool, {scheduleId: pre.schedule_id, linkId: pre.link_id}, body);
}

// Logged-in submission: no link, so nothing is consumed.
export async function submitPodForSchedule(pool, scheduleId, body) {
  return submitWithin(pool, {scheduleId, linkId: null}, body);
}
