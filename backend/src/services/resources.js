import { check } from '../errors.js';
import { bodyObject, driverPhone, number, text } from '../validation.js';
import { CONFIG_LOCK, transaction } from './deliveries.js';
import { SCHEDULING_LOCK } from './trips.js';
import { audit } from './configuration.js';

export async function resourceList(db) {
  return (await db.query(`SELECT u.id,u.full_name,u.preferred_name,u.email,u.is_active,c.phone_number
    FROM app_users u LEFT JOIN driver_contact_details c ON c.driver_user_id=u.id
    WHERE u.role='DRIVER' ORDER BY u.id`)).rows;
}

async function current(db,kind,resourceId) {
  const row=kind==='driver' ? (await db.query("SELECT id,full_name,email,is_active FROM app_users WHERE id=$1 AND role='DRIVER' FOR UPDATE",[resourceId])).rows[0]
    : (await db.query('SELECT * FROM vehicles WHERE id=$1 FOR UPDATE',[resourceId])).rows[0];
  check(row,404,`${kind==='driver'?'Driver':'Vehicle'} not found`);
  if(kind==='driver') row.phone_number=(await db.query('SELECT phone_number FROM driver_contact_details WHERE driver_user_id=$1',[resourceId])).rows[0]?.phone_number ?? null;
  return row;
}

async function lockResources(db) {
  await db.query('SELECT pg_advisory_xact_lock($1)',[CONFIG_LOCK]);
  await db.query('SELECT pg_advisory_xact_lock($1)',[SCHEDULING_LOCK]);
}

async function booking(db,kind,resourceId) {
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
      await db.query(`INSERT INTO driver_contact_details(driver_user_id,phone_number,updated_by) VALUES ($1,$2,$3)
        ON CONFLICT(driver_user_id) DO UPDATE SET phone_number=EXCLUDED.phone_number,updated_by=EXCLUDED.updated_by,updated_at=NOW()`,[resourceId,input.phone_number,actor.id]);
      saved.phone_number=input.phone_number;
    } else {
      // Compare each trip's aggregate shipment load, retaining completed stops in its load budget.
      const overload=(await db.query(`SELECT t.id FROM delivery_trips t JOIN delivery_schedules s ON s.trip_id=t.id AND s.status<>'CANCELLED'
        JOIN delivery_requests r ON r.id=s.delivery_request_id WHERE t.vehicle_id=$1 AND t.status='OPEN'
        AND (t.scheduled_end>NOW() OR EXISTS(SELECT 1 FROM delivery_schedules active WHERE active.trip_id=t.id AND active.status='IN_PROGRESS'))
        GROUP BY t.id HAVING sum(r.shipment_weight_kg)>$2::numeric LIMIT 1`,[resourceId,input.max_load_kg])).rows[0];
      check(!overload,409,`Capacity is below the booked load on shared trip #${overload?.id}. Reassign its deliveries first`);
      const invalid=(await db.query(`SELECT s.delivery_request_id FROM delivery_schedules s JOIN delivery_requests r ON r.id=s.delivery_request_id
        WHERE s.vehicle_id=$1 AND (s.status='IN_PROGRESS' OR (s.status='PLANNED' AND s.scheduled_end>NOW()))
        AND ((s.trip_id IS NULL AND r.shipment_weight_kg>$2::numeric) OR (r.requested_vehicle_type IS NOT NULL AND r.requested_vehicle_type<>$3)) LIMIT 1`,[resourceId,input.max_load_kg,input.vehicle_type])).rows[0];
      check(!invalid,409,`Vehicle capacity or type would invalidate DF-${String(invalid?.delivery_request_id).padStart(4,'0')}. Reassign it first`);
      saved=(await db.query('UPDATE vehicles SET plate_number=$2,vehicle_type=$3,max_load_kg=$4,capacity_confirmed=TRUE WHERE id=$1 RETURNING *',[resourceId,input.plate_number,input.vehicle_type,input.max_load_kg])).rows[0];
    }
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
      const reserved=await booking(db,kind,resourceId);
      check(!reserved,409,`Cannot deactivate: assigned to ${reserved}. Undo/reassign its planned bookings or cancel its empty trip first`);
    }
    const table=kind==='driver'?'app_users':'vehicles';
    await db.query(`UPDATE ${table} SET is_active=$2 WHERE id=$1`,[resourceId,body.is_active]);
    if(kind==='driver' && !body.is_active) await db.query('UPDATE api_access_tokens SET revoked_at=NOW() WHERE user_id=$1 AND revoked_at IS NULL',[resourceId]);
    const saved={...before,is_active:body.is_active};
    await audit(db,actor,kind,resourceId,before,{...saved,reason});
    return saved;
  });
}
