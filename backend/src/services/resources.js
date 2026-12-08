import {revokeDriverAccess} from './driverLogin.js';
import {isDeepStrictEqual} from 'node:util';
import { check } from '../errors.js';
import { bodyObject, driverPhone, number, text } from '../validation.js';
import { CONFIG_LOCK, transaction } from './deliveries.js';
import { SCHEDULING_LOCK } from './trips.js';
import { audit } from './configuration.js';
import { driverContactStore, readDriverPhone, saveDriverPhone } from './driverContacts.js';

export async function resourceList(db) {
  const store = await driverContactStore(db);
  return (await db.query(`SELECT u.id,u.full_name,u.preferred_name,u.email,u.is_active,u.driver_working_hours,c.${store.phone} AS phone_number
    FROM app_users u LEFT JOIN ${store.table} c ON c.${store.driver}=u.id
    WHERE u.role='DRIVER' ORDER BY u.id`)).rows;
}

function workingHours(value) {
  if (value === null) return null;
  check(Array.isArray(value) && value.length <= 7, 400, 'Provide up to seven workdays');
  const seen = new Set();
  const clock = /^([01]\d|2[0-3]):[0-5]\d$/;
  return value.map(row => {
    bodyObject(row, ['day', 'start', 'end']);
    const {day, start, end} = row;
    check(Number.isInteger(day) && day >= 1 && day <= 7 && !seen.has(day), 400, 'Use each weekday at most once (Monday = 1)');
    check(typeof start === 'string' && typeof end === 'string' && clock.test(start) && clock.test(end) && start < end,
      400, 'Enter a start and a later end on the same day (MYT)');
    seen.add(day);
    return {day, start, end};
  }).sort((a,b) => a.day-b.day);
}

export async function saveDriverWorkingHours(pool, actor, driverId, body) {
  bodyObject(body, ['working_hours', 'expected_working_hours']);
  const hours = workingHours(body.working_hours);
  const expected = workingHours(body.expected_working_hours);
  return transaction(pool, async db => {
    await db.query('SELECT pg_advisory_xact_lock($1)', [CONFIG_LOCK]);
    check((await db.query("SELECT 1 FROM app_users WHERE id=$1 AND role='LOGISTICS' AND is_active FOR SHARE", [actor.id])).rowCount,
      403, 'Only Logistics can edit driver working hours');
    const driver = (await db.query("SELECT driver_working_hours FROM app_users WHERE id=$1 AND role='DRIVER' FOR UPDATE", [driverId])).rows[0];
    check(driver, 404, 'Driver not found');
    const before = driver.driver_working_hours;
    check(isDeepStrictEqual(before, expected), 409, 'Working hours changed. Refresh Resources before saving');
    if (!isDeepStrictEqual(before, hours)) {
      await db.query('UPDATE app_users SET driver_working_hours=$2 WHERE id=$1',
        [driverId, hours === null ? null : JSON.stringify(hours)]);
      await audit(db, actor, 'driver_working_hours', driverId, {working_hours: before}, {working_hours: hours});
    }
    return {driver_id: driverId, working_hours: hours};
  });
}

async function current(db,kind,resourceId) {
  const row=kind==='driver' ? (await db.query("SELECT id,full_name,email,is_active FROM app_users WHERE id=$1 AND role='DRIVER' FOR UPDATE",[resourceId])).rows[0]
    : (await db.query('SELECT * FROM vehicles WHERE id=$1 FOR UPDATE',[resourceId])).rows[0];
  check(row,404,`${kind==='driver'?'Driver':'Vehicle'} not found`);
  if(kind==='driver') row.phone_number=await readDriverPhone(db,resourceId);
  return row;
}

async function lockResources(db) {
  await db.query('SELECT pg_advisory_xact_lock($1)',[CONFIG_LOCK]);
  await db.query('SELECT pg_advisory_xact_lock($1)',[SCHEDULING_LOCK]);
}

export async function resourceBooking(db,kind,resourceId) {
  const column=kind==='driver'?'driver_id':'vehicle_id';
  const schedule=(await db.query(`SELECT id,delivery_request_id FROM delivery_schedules
    WHERE ${column}=$1 AND (status='IN_PROGRESS' OR (status='PLANNED' AND scheduled_end>NOW())) ORDER BY id LIMIT 1`,[resourceId])).rows[0];
  if(schedule) return `DF-${String(schedule.delivery_request_id).padStart(4,'0')} (schedule #${schedule.id})`;
  const trip=(await db.query(`SELECT t.id FROM delivery_trips t WHERE ${column}=$1 AND status='OPEN'
    AND (scheduled_end>NOW() OR EXISTS (SELECT 1 FROM delivery_schedules s WHERE s.trip_id=t.id AND s.status='IN_PROGRESS')) ORDER BY id LIMIT 1`,[resourceId])).rows[0];
  return trip ? `shared trip #${trip.id}` : null;
}

export async function editResource(pool,actor,kind,resourceId,body) {
  bodyObject(body,kind==='driver'?['full_name','email','phone_number']:['plate_number','vehicle_type','max_load_kg']);
  let input;
  if(kind==='driver') {
    const email=text(body.email,'email',255).toLowerCase();
    check(/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email),400,'Enter a valid email address');
    input={full_name:text(body.full_name,'full_name',150),email,phone_number:driverPhone(body.phone_number)};
  } else input={plate_number:text(body.plate_number,'plate_number',30),vehicle_type:text(body.vehicle_type,'vehicle_type',50),max_load_kg:number(body.max_load_kg,'max_load_kg',0.01,99999999.99)};
  return transaction(pool,async db=>{
    await lockResources(db);
    const before=await current(db,kind,resourceId);
    let saved;
    if(kind==='driver') {
      check(!(await db.query('SELECT 1 FROM app_users WHERE lower(email)=$1 AND id<>$2',[input.email,resourceId])).rowCount,409,'An account already uses this email address');
      saved=(await db.query("UPDATE app_users SET full_name=$2,email=$3 WHERE id=$1 RETURNING id,full_name,email,is_active",[resourceId,input.full_name,input.email])).rows[0];
      await saveDriverPhone(db,resourceId,input.phone_number,actor.id);
      saved.phone_number=input.phone_number;
    } else {
      // Compare each trip's aggregate shipment load, retaining completed stops in its load budget.
      const overload=(await db.query(`SELECT t.id FROM delivery_trips t JOIN delivery_schedules s ON s.trip_id=t.id AND s.status<>'CANCELLED'
        JOIN delivery_requests r ON r.id=s.delivery_request_id LEFT JOIN delivery_batches b ON b.id=s.batch_id WHERE t.vehicle_id=$1 AND t.status='OPEN'
        AND (t.scheduled_end>NOW() OR EXISTS(SELECT 1 FROM delivery_schedules active WHERE active.trip_id=t.id AND active.status='IN_PROGRESS'))
        GROUP BY t.id HAVING sum(coalesce(b.weight_kg,r.shipment_weight_kg))>$2::numeric LIMIT 1`,[resourceId,input.max_load_kg])).rows[0];
      check(!overload,409,`Capacity is below the booked load on shared trip #${overload?.id}. Reassign its deliveries first`);
      const invalid=(await db.query(`SELECT s.delivery_request_id FROM delivery_schedules s JOIN delivery_requests r ON r.id=s.delivery_request_id LEFT JOIN delivery_batches b ON b.id=s.batch_id
        WHERE s.vehicle_id=$1 AND (s.status='IN_PROGRESS' OR (s.status='PLANNED' AND s.scheduled_end>NOW()))
        AND ((s.trip_id IS NULL AND coalesce(b.weight_kg,r.shipment_weight_kg)>$2::numeric) OR (r.requested_vehicle_type IS NOT NULL AND r.requested_vehicle_type<>$3)) LIMIT 1`,[resourceId,input.max_load_kg,input.vehicle_type])).rows[0];
      check(!invalid,409,`Vehicle capacity or type would invalidate DF-${String(invalid?.delivery_request_id).padStart(4,'0')}. Reassign it first`);
      saved=(await db.query('UPDATE vehicles SET plate_number=$2,vehicle_type=$3,max_load_kg=$4,capacity_confirmed=TRUE WHERE id=$1 RETURNING *',[resourceId,input.plate_number,input.vehicle_type,input.max_load_kg])).rows[0];
    }
    if(kind==='driver' && before.phone_number!==saved.phone_number) await revokeDriverAccess(db,resourceId,actor.id);
    await audit(db,actor,kind,resourceId,before,saved);
    return saved;
  });
}

export async function resourceStatus(pool,actor,kind,resourceId,body) {
  bodyObject(body,['is_active','reason']);
  check(typeof body.is_active==='boolean',400,'is_active must be boolean');
  const reason=text(body.reason,'Reason',1000);
  return transaction(pool,async db=>{
    await lockResources(db);
    const before=await current(db,kind,resourceId);
    check(before.is_active!==body.is_active,409,'Resource already has this status. Refresh the list');
    if(!body.is_active) {
      const reserved=await resourceBooking(db,kind,resourceId);
      check(!reserved,409,`Cannot deactivate: assigned to ${reserved}. Use permitted resource correction or obtain Management approval to release its planned bookings; cancel any empty trip separately`);
    }
    const table=kind==='driver'?'app_users':'vehicles';
    await db.query(`UPDATE ${table} SET is_active=$2 WHERE id=$1`,[resourceId,body.is_active]);
    if(kind==='driver' && !body.is_active) await db.query('UPDATE api_access_tokens SET revoked_at=NOW() WHERE user_id=$1 AND revoked_at IS NULL',[resourceId]);
    const saved={...before,is_active:body.is_active};
    if(kind==='driver' && !body.is_active) await revokeDriverAccess(db,resourceId,actor.id);
    await audit(db,actor,kind,resourceId,before,{...saved,reason});
    return saved;
  });
}

export async function reportVehicleBreakdown(pool, actor, vehicleId, body) {
  bodyObject(body, ['reason']);
  const reason = text(body.reason, 'Breakdown details', 1000);
  return transaction(pool, async db => {
    await lockResources(db);
    const vehicle = await current(db, 'vehicle', vehicleId);
    const reporter = (await db.query("SELECT full_name FROM app_users WHERE id=$1 AND role='LOGISTICS' AND is_active FOR SHARE", [actor.id])).rows[0];
    check(reporter, 403, 'Only Logistics can report a vehicle breakdown');
    const affected = (await db.query(`
      SELECT r.id AS request_id, r.requested_by, r.so_number, r.po_number, r.po_numbers,
        s.id AS schedule_id, s.scheduled_start, b.batch_number, b.do_number
      FROM delivery_schedules s
      JOIN delivery_requests r ON r.id=s.delivery_request_id
      LEFT JOIN delivery_batches b ON b.id=s.batch_id
      LEFT JOIN delivery_trips t ON t.id=s.trip_id
      WHERE coalesce(t.vehicle_id,s.vehicle_id)=$1 AND s.status IN ('PLANNED','IN_PROGRESS')
        AND r.status='APPROVED'
      ORDER BY s.scheduled_start,s.id
      FOR SHARE OF s,r`, [vehicleId])).rows;
    const byRequest = new Map();
    for (const row of affected) {
      const entry = byRequest.get(row.request_id) ?? {row, schedules: []};
      entry.schedules.push({schedule_id: row.schedule_id, scheduled_start: row.scheduled_start,
        batch_number: row.batch_number, do_number: row.do_number});
      byRequest.set(row.request_id, entry);
    }
    await audit(db, actor, 'vehicle_breakdown', vehicleId, null, {
      plate_number: vehicle.plate_number, reason, schedule_ids: affected.map(row => row.schedule_id),
    });
    for (const {row, schedules} of byRequest.values()) {
      const order = {request_id: row.request_id, request_number: 'DF-'+String(row.request_id).padStart(4,'0'),
        so_number: row.so_number, po_number: row.po_number, po_numbers: row.po_numbers,
        plate_number: vehicle.plate_number, affected_schedules: schedules};
      await db.query(`
        INSERT INTO request_amendment_notifications
          (recipient_id,delivery_request_id,actor_id,actor_name,actor_role,amendment_type,reason,order_snapshot,changes)
        VALUES ($1,$2,$3,$4,'LOGISTICS','VEHICLE_BREAKDOWN',$5,$6,$7)`,
      [row.requested_by, row.request_id, actor.id, reporter.full_name, reason, JSON.stringify(order),
        JSON.stringify([{field: 'vehicle_breakdown', label: 'Vehicle breakdown reported', before: null, after: vehicle.plate_number}])]);
    }
    return {
      affected_requests: byRequest.size,
      affected_schedules: [...byRequest.values()].flatMap(({row, schedules}) =>
        schedules.map(schedule => ({request_id: row.request_id, ...schedule}))),
    };
  });
}
