import { check } from '../errors.js';

// Columns a driver is allowed to see. Costs, pricing and policy snapshots are left out on purpose.
const DRIVER_FIELDS = `
  s.id AS schedule_id, s.status, s.scheduled_start, s.scheduled_end,
  v.plate_number, v.vehicle_type,
  r.id AS request_id, r.so_number, r.po_number, r.po_numbers, r.customer_name, r.delivery_address, r.delivery_zone,
  r.customer_contact_name, r.customer_contact_phone,
  r.delivery_type, to_char(r.requested_date,'YYYY-MM-DD') AS requested_date,
  r.preferred_run, r.priority, r.urgency,
  r.project_details,r.shipment_size, coalesce(b.weight_kg,r.shipment_weight_kg) AS shipment_weight_kg, r.requirements,b.batch_number,b.do_number,b.packages`;

// Only schedules assigned to this driver. The driver id comes from the token, never from the browser.
export async function listAssigned(pool, actor, tab=null) {
  check(tab===null||['today','upcoming','history'].includes(tab),400,'Unknown delivery tab');
  const day="(s.scheduled_start AT TIME ZONE 'Asia/Kuala_Lumpur')::date",today="(clock_timestamp() AT TIME ZONE 'Asia/Kuala_Lumpur')::date";
  const scope=tab==='today'?`s.status<>'CANCELLED' AND ${day}=${today}`:tab==='upcoming'?`s.status NOT IN ('CANCELLED','COMPLETED') AND ${day}>${today}`:tab==='history'?`(${day}<${today} OR s.status IN ('COMPLETED','CANCELLED'))`:"s.status<>'CANCELLED'";
  const { rows } = await pool.query(`SELECT ${DRIVER_FIELDS}
    FROM delivery_schedules s
    JOIN delivery_requests r ON r.id = s.delivery_request_id
    JOIN vehicles v ON v.id = s.vehicle_id LEFT JOIN delivery_batches b ON b.id=s.batch_id
    WHERE s.driver_id = $1 AND ${scope}
    ORDER BY s.scheduled_start, s.id`, [actor.id]);
  return rows;
}

export async function assignedDetail(pool, actor, scheduleId) {
  const { rows } = await pool.query(`SELECT ${DRIVER_FIELDS}
    FROM delivery_schedules s
    JOIN delivery_requests r ON r.id = s.delivery_request_id
    JOIN vehicles v ON v.id = s.vehicle_id LEFT JOIN delivery_batches b ON b.id=s.batch_id
    WHERE s.id = $1 AND s.driver_id = $2`, [scheduleId, actor.id]);
  // Another driver's schedule gives the same 404 as one that doesn't exist.
  check(rows.length === 1, 404, 'Delivery not found');
  return rows[0];
}
