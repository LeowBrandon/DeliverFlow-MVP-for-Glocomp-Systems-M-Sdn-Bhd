import { check } from '../errors.js';

// Columns a driver is allowed to see. Costs, pricing and policy snapshots are left out on purpose.
const DRIVER_FIELDS = `
  s.id AS schedule_id, s.status, s.scheduled_start, s.scheduled_end,
  v.plate_number, v.vehicle_type,
  r.id AS request_id, r.customer_name, r.delivery_address, r.delivery_zone,
  r.customer_contact_name, r.customer_contact_phone,
  r.delivery_type, to_char(r.requested_date,'YYYY-MM-DD') AS requested_date,
  r.preferred_run, r.priority, r.urgency,
  r.shipment_size, r.shipment_weight_kg, r.requirements`;

// Today / Upcoming / History are worked out at Malaysia midnight, not UTC midnight,
// so a 00:30 Malaysia delivery is still "today" for the driver.
const MALAYSIA_TODAY = `(clock_timestamp() AT TIME ZONE 'Asia/Kuala_Lumpur')::date`;
const SCHEDULE_DAY = `(s.scheduled_start AT TIME ZONE 'Asia/Kuala_Lumpur')::date`;

export const DRIVER_TABS = ['today', 'upcoming', 'history'];

// Only schedules assigned to this driver. The driver id comes from the session, never from the browser.
export async function listAssigned(pool, actor, tab = 'today') {
  check(DRIVER_TABS.includes(tab), 400, 'Unknown delivery tab');
  let scope;
  if (tab === 'today') {
    // Cancelled attempts belong to History, not to the working list.
    scope = `AND s.status <> 'CANCELLED' AND ${SCHEDULE_DAY} = ${MALAYSIA_TODAY}`;
  } else if (tab === 'upcoming') {
    scope = `AND s.status NOT IN ('CANCELLED','COMPLETED') AND ${SCHEDULE_DAY} > ${MALAYSIA_TODAY}`;
  } else {
    // History keeps the finished and failed attempts, so cancellations stay visible.
    scope = `AND (${SCHEDULE_DAY} < ${MALAYSIA_TODAY} OR s.status IN ('COMPLETED','CANCELLED'))`;
  }
  const { rows } = await pool.query(`SELECT ${DRIVER_FIELDS}
    FROM delivery_schedules s
    JOIN delivery_requests r ON r.id = s.delivery_request_id
    JOIN vehicles v ON v.id = s.vehicle_id
    WHERE s.driver_id = $1 ${scope}
    ORDER BY s.scheduled_start, s.id`, [actor.id]);
  return rows;
}

export async function assignedDetail(pool, actor, scheduleId) {
  const { rows } = await pool.query(`SELECT ${DRIVER_FIELDS}
    FROM delivery_schedules s
    JOIN delivery_requests r ON r.id = s.delivery_request_id
    JOIN vehicles v ON v.id = s.vehicle_id
    WHERE s.id = $1 AND s.driver_id = $2`, [scheduleId, actor.id]);
  // Another driver's schedule gives the same 404 as one that doesn't exist.
  check(rows.length === 1, 404, 'Delivery not found');
  return rows[0];
}
