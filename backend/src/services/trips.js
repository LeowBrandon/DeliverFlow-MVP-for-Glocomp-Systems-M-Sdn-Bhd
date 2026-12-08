import { check } from '../errors.js';
import { bodyObject, date, id, number, scheduleInput, text } from '../validation.js';
import { transaction } from './deliveries.js';
import {batchContext,batchRequest,notifyBatchSchedule} from './batches.js';
import {applyPublishedStatuses} from './departureStatus.js';

// Shared by legacy scheduling and trip operations. Serializes capacity/resource decisions.
export const SCHEDULING_LOCK = 7512403;
const zoneKey = value => String(value ?? '').trim().toLowerCase();
async function record(db, actor, tripId, action, value) {
  await db.query(`INSERT INTO configuration_audit_records(actor_id,entity_type,entity_id,after_value)
    VALUES ($1,'delivery_trip',$2,$3)`, [actor.id, String(tripId), JSON.stringify({action, ...value})]);
}

export async function resourceConflict(db, vehicle, driver, start, end, excludeScheduleId = null) {
  return (await db.query(`SELECT 1 FROM delivery_schedules WHERE status<>'CANCELLED' AND id IS DISTINCT FROM $5::bigint
    AND (vehicle_id=$1 OR driver_id=$2 OR external_driver_phone=(SELECT phone_e164 FROM driver_contacts WHERE driver_id=$2)) AND scheduled_start<$4 AND scheduled_end>$3
    UNION ALL SELECT 1 FROM delivery_trips WHERE status='OPEN'
    AND (vehicle_id=$1 OR driver_id=$2) AND scheduled_start<$4 AND scheduled_end>$3 LIMIT 1`,
  [vehicle, driver, start, end, excludeScheduleId])).rowCount > 0;
}

export async function createTrip(pool, actor, body) {
  bodyObject(body, ['vehicle_id','driver_id','delivery_zone','date','run','scheduled_end','max_stops']);
  const day = date(body.date), zone = text(body.delivery_zone, 'delivery_zone', 100);
  check(['MORNING','AFTERNOON'].includes(body.run), 400, 'Choose MORNING or AFTERNOON');
  const maxStops = number(body.max_stops, 'max_stops', 1, 1000, 0);
  check(body.driver_id != null, 400, 'An assigned driver is required');
  const start = `${day}T${body.run === 'MORNING' ? '10' : '15'}:00:00+08:00`;
  const input = scheduleInput({vehicle_id: body.vehicle_id, driver_id: body.driver_id, scheduled_start: start, scheduled_end: body.scheduled_end},
    {delivery_type: 'NORMAL', requested_date: day, preferred_run: body.run});
  check(+input.start > Date.now(), 422, 'Trip departure must be in the future');
  return transaction(pool, async db => {
    await db.query('SELECT pg_advisory_xact_lock($1)', [SCHEDULING_LOCK]);
    const vehicle = (await db.query('SELECT * FROM vehicles WHERE id=$1 FOR UPDATE', [input.vehicle])).rows[0];
    const driver = (await db.query('SELECT * FROM app_users WHERE id=$1 FOR UPDATE', [input.driver])).rows[0];
    check(vehicle?.is_active && vehicle.capacity_confirmed && Number(vehicle.max_load_kg) > 0, 422, 'Active vehicle with a load capacity required');
    check(driver?.is_active && driver.role === 'DRIVER', 422, 'Active driver required');
    check(!await resourceConflict(db, input.vehicle, input.driver, input.start, input.end), 409, 'Vehicle or driver is already reserved during this interval');
    const trip = (await db.query(`INSERT INTO delivery_trips(vehicle_id,driver_id,delivery_zone,scheduled_start,scheduled_end,max_stops,created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`, [input.vehicle,input.driver,zone,input.start,input.end,maxStops,actor.id])).rows[0];
    await record(db, actor, trip.id, 'created', trip);
    return trip;
  });
}

export async function assignTrip(pool, actor, requestId, body) {
  return transaction(pool,db=>assignTripInTransaction(db,actor,requestId,body));
}

export async function assignTripInTransaction(db, actor, requestId, body) {
  bodyObject(body, ['trip_id','batch_id']);
  const tripId = id(String(body.trip_id ?? ''));
    await db.query('SELECT pg_advisory_xact_lock($1)', [SCHEDULING_LOCK]);
    const trip = (await db.query('SELECT * FROM delivery_trips WHERE id=$1 FOR UPDATE', [tripId])).rows[0];
    check(trip && trip.status === 'OPEN' && +trip.scheduled_start > Date.now(), 409, 'Trip is not open for bookings');
    let request = (await db.query("SELECT *,to_char(requested_date,'YYYY-MM-DD') AS requested_date FROM delivery_requests WHERE id=$1 FOR UPDATE", [requestId])).rows[0];
    check(request, 404, 'Request not found');
    check(request.status === 'APPROVED', 409, 'Only approved requests can be scheduled');
    check(!request.priority_review_required,409,'Logistics or Management must review priority and urgency before scheduling');
    const batch=await batchContext(db,request,body.batch_id);
    request=batchRequest(request,batch,trip.scheduled_start);
    check(request.delivery_type === 'NORMAL', 422, 'Shared trips support Normal delivery; use flexible scheduling for Project / Event');
    check(zoneKey(request.delivery_zone) === zoneKey(trip.delivery_zone), 422, 'Request zone must match the trip zone');
    scheduleInput({vehicle_id: trip.vehicle_id, driver_id: trip.driver_id, scheduled_start: trip.scheduled_start.toISOString(), scheduled_end: trip.scheduled_end.toISOString()}, request);
    const vehicle = (await db.query('SELECT * FROM vehicles WHERE id=$1 FOR UPDATE', [trip.vehicle_id])).rows[0];
    const driver = (await db.query('SELECT * FROM app_users WHERE id=$1 FOR UPDATE', [trip.driver_id])).rows[0];
    check(vehicle?.is_active && driver?.is_active && driver.role === 'DRIVER', 422, 'Trip vehicle or driver is unavailable');
    check(!request.requested_vehicle_type || request.requested_vehicle_type === vehicle.vehicle_type, 422, 'Vehicle type does not match request');
    const usage = (await db.query(`SELECT count(*)::int AS stops,coalesce(sum(coalesce(b.weight_kg,r.shipment_weight_kg)),0) AS kg
      FROM delivery_schedules s JOIN delivery_requests r ON r.id=s.delivery_request_id LEFT JOIN delivery_batches b ON b.id=s.batch_id WHERE s.trip_id=$1 AND s.status<>'CANCELLED'`, [tripId])).rows[0];
    check(usage.stops < trip.max_stops, 409, 'Trip has no remaining delivery stops');
    // Compare hundredths of kg, avoiding floating point additions around capacity boundaries.
    check(vehicle.capacity_confirmed && vehicle.max_load_kg != null && Math.round(Number(usage.kg)*100) + Math.round(Number(request.shipment_weight_kg)*100) <= Math.round(Number(vehicle.max_load_kg)*100), 409, 'Trip has insufficient remaining load capacity');
    const existing = (await db.query(`SELECT 1 FROM delivery_schedules WHERE status<>'CANCELLED' AND
      ((delivery_request_id=$1 AND ($7::bigint IS NULL OR batch_id=$7)) OR ((vehicle_id=$2 OR driver_id=$3) AND trip_id IS DISTINCT FROM $4::bigint AND scheduled_start<$6 AND scheduled_end>$5)) LIMIT 1`,
    [requestId,trip.vehicle_id,trip.driver_id,tripId,trip.scheduled_start,trip.scheduled_end,batch?.id ?? null])).rowCount;
    check(!existing, 409, 'Request is already scheduled or resources conflict');
    const saved = (await db.query(`INSERT INTO delivery_schedules(delivery_request_id,vehicle_id,driver_id,scheduled_start,scheduled_end,scheduled_by,trip_id,batch_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`, [requestId,trip.vehicle_id,trip.driver_id,trip.scheduled_start,trip.scheduled_end,actor.id,tripId,batch?.id ?? null])).rows[0];
    await record(db, actor, tripId, 'request_assigned', {request_id: requestId, schedule_id: saved.id});
    await notifyBatchSchedule(db,actor,saved,'Assigned delivery batch to a shared trip');
    return saved;
}

export async function cancelTrip(pool, actor, tripId, body) {
  bodyObject(body, ['reason']);
  const reason = text(body.reason, 'reason', 1000);
  return transaction(pool, async db => {
    await db.query('SELECT pg_advisory_xact_lock($1)', [SCHEDULING_LOCK]);
    const trip = (await db.query('SELECT * FROM delivery_trips WHERE id=$1 FOR UPDATE', [tripId])).rows[0];
    check(trip?.status === 'OPEN' && +trip.scheduled_start > Date.now(), 409, 'Only future open trips can be cancelled');
    // Occupied trips need coordinated driver/POD rescheduling, not silent cancellation.
    check(!(await db.query("SELECT 1 FROM delivery_schedules WHERE trip_id=$1 AND status<>'CANCELLED'", [tripId])).rowCount, 409, 'Trip has assigned deliveries; coordinate their cancellation/rescheduling first');
    await db.query("UPDATE delivery_trips SET status='CANCELLED' WHERE id=$1", [tripId]);
    await record(db, actor, tripId, 'cancelled', {reason});
    return {id: tripId, status: 'CANCELLED'};
  });
}

export async function availability(pool, query, operational = false) {
  const day = date(query.date);
  const days = query.days === undefined ? 1 : Number(query.days);
  check(days === 1 || days === 7, 400, 'days must be 1 or 7');
  const zone = query.zone === undefined || query.zone === '' ? null : text(query.zone, 'zone', 100);
  const weight = query.weight_kg === undefined || query.weight_kg === '' ? null : number(Number(query.weight_kg), 'weight_kg', 0.01, 99999999.99);
  const vehicleType = query.vehicle_type === undefined || query.vehicle_type === '' ? null : text(query.vehicle_type, 'vehicle_type', 50);
  const start = `${day}T00:00:00+08:00`;
  return transaction(pool,async db=>{
  await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  const settings=(await db.query('SELECT limited_load_percent,limited_stops FROM delivery_availability_settings WHERE id=TRUE')).rows[0];
  const rows = (await db.query(`SELECT t.id,t.delivery_zone,t.scheduled_start,t.scheduled_end,t.max_stops,
    v.vehicle_type,v.max_load_kg,v.capacity_confirmed,v.is_active AS vehicle_active,d.is_active AS driver_active,d.role AS driver_role,
    count(s.id)::int AS used_stops,coalesce(sum(coalesce(b.weight_kg,r.shipment_weight_kg)),0) AS used_kg,
    CASE WHEN $2 THEN v.plate_number END AS plate_number,CASE WHEN $2 THEN d.full_name END AS driver_name,
    CASE WHEN $2 THEN d.driver_working_hours END AS driver_working_hours
    FROM delivery_trips t JOIN vehicles v ON v.id=t.vehicle_id JOIN app_users d ON d.id=t.driver_id
    LEFT JOIN delivery_schedules s ON s.trip_id=t.id AND s.status<>'CANCELLED'
    LEFT JOIN delivery_requests r ON r.id=s.delivery_request_id LEFT JOIN delivery_batches b ON b.id=s.batch_id
    WHERE t.status='OPEN' AND t.scheduled_start >= $1::timestamptz AND t.scheduled_start < $1::timestamptz+$3::int*INTERVAL '24 hours'
    GROUP BY t.id,v.id,d.id ORDER BY t.scheduled_start,t.id`, [start,operational,days])).rows;
  const exclusive = (await db.query(`SELECT s.id,r.delivery_zone,r.delivery_type,s.scheduled_start,s.scheduled_end,v.vehicle_type,
    CASE WHEN $2 THEN s.delivery_request_id END AS request_id,
    CASE WHEN $2 THEN v.plate_number END AS plate_number,CASE WHEN $2 THEN u.full_name END AS driver_name
    FROM delivery_schedules s JOIN delivery_requests r ON r.id=s.delivery_request_id
    LEFT JOIN vehicles v ON v.id=s.vehicle_id LEFT JOIN app_users u ON u.id=s.driver_id
    WHERE s.trip_id IS NULL AND s.transport_mode='INTERNAL' AND s.status<>'CANCELLED' AND s.scheduled_start<$1::timestamptz+$3::int*INTERVAL '24 hours'
    AND s.scheduled_end>$1::timestamptz ORDER BY s.scheduled_start,s.id`,[start,operational,days])).rows;
  const plannedZones = [...new Set([...rows,...exclusive].map(r => r.delivery_zone).filter(Boolean))].sort();
  const trips = rows.filter(r => (!zone || zoneKey(r.delivery_zone) === zoneKey(zone)) && (!vehicleType || r.vehicle_type === vehicleType)).map(r => {
    const remainingKg = Math.max(0, Math.round((Number(r.max_load_kg)-Number(r.used_kg))*100)/100);
    const remainingStops = Math.max(0,r.max_stops-r.used_stops);
    const lowLoad=Math.round(remainingKg*100)*100<=Math.round(Number(r.max_load_kg)*100)*settings.limited_load_percent;
    const status = +r.scheduled_start <= Date.now() ? 'DEPARTED' : !r.capacity_confirmed || !r.vehicle_active || !r.driver_active || r.driver_role !== 'DRIVER' || r.max_load_kg == null ? 'UNAVAILABLE' : remainingKg <= 0 || remainingStops === 0 ? 'FULL' : weight !== null && weight > remainingKg ? 'NO_FIT' : lowLoad || remainingStops<=settings.limited_stops ? 'LIMITED' : 'AVAILABLE';
    return {id:r.id,zone:r.delivery_zone,vehicle_type:r.vehicle_type,scheduled_start:r.scheduled_start,scheduled_end:r.scheduled_end,max_load_kg:Number(r.max_load_kg),max_stops:r.max_stops,remaining_kg:remainingKg,remaining_stops:remainingStops,status,
      ...(operational ? {plate_number:r.plate_number,driver_name:r.driver_name,driver_working_hours:r.driver_working_hours} : {})};
  });
  const dates = Array.from({length:days},(_,index) => new Date(Date.parse(`${day}T00:00:00Z`)+index*86400000).toISOString().slice(0,10));
  const calendar = dates.map(date => ({date, runs: ['MORNING','AFTERNOON'].map((run,i) => {
    const departure = new Date(`${date}T${i === 0 ? '10' : '15'}:00:00+08:00`);
    const group = trips.filter(t => +t.scheduled_start === +departure);
    const reservations=exclusive.filter(r=>+r.scheduled_start<=+departure && +r.scheduled_end>+departure && (!zone || zoneKey(r.delivery_zone)===zoneKey(zone)) && (!vehicleType || r.vehicle_type===vehicleType)).map(r=>({id:r.id,zone:r.delivery_zone,delivery_type:r.delivery_type,vehicle_type:r.vehicle_type,scheduled_start:r.scheduled_start,scheduled_end:r.scheduled_end,
      ...(operational ? {request_id:r.request_id,plate_number:r.plate_number,driver_name:r.driver_name} : {})}));
    const status = +departure <= Date.now() ? 'DEPARTED' : !group.length ? reservations.length ? 'RESERVED' : 'NOT_PLANNED' : group.some(t => t.status === 'AVAILABLE') ? 'AVAILABLE' : group.some(t => t.status === 'LIMITED') ? 'LIMITED' : group.some(t => t.status === 'UNAVAILABLE') ? 'CHECK_LOGISTICS' : group.some(t => t.status === 'NO_FIT') ? 'NO_FIT' : 'FULL';
    return {run,departure,status,trips:group,reservations};
  })}));
  const zoneLists=await applyPublishedStatuses(db,calendar,zone,operational,plannedZones);
  return {date:day,zone,weight_kg:weight,vehicle_type:vehicleType,...zoneLists,runs:calendar[0].runs,days:calendar,settings,checked_at:new Date().toISOString(),status_source:'MANUAL'};
  });
}
