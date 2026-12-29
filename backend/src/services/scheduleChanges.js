import {check} from '../errors.js';
import {authorizeActor} from '../auth.js';
import {bodyObject,scalarId,number,text} from '../validation.js';
import {transaction} from './deliveries.js';
import {SCHEDULING_LOCK,resourceConflict} from './trips.js';
import {audit} from './configuration.js';
import {notifyRequestAmendment} from './requestUpdates.js';

const staff=actor=>check(['LOGISTICS','MANAGEMENT','ADMIN'].includes(actor.role),403,'Operational access required');
async function lockSchedule(db,scheduleId) {
  await db.query('SELECT pg_advisory_xact_lock($1)',[SCHEDULING_LOCK]);
  const row=(await db.query('SELECT * FROM delivery_schedules WHERE id=$1 FOR UPDATE',[scheduleId])).rows[0];
  check(row,404,'Schedule not found');
  check(row.status==='PLANNED',409,'Only a planned delivery may be changed; preserve started and completed attempts');
  check(!(await db.query('SELECT 1 FROM pod_submissions WHERE schedule_id=$1',[scheduleId])).rowCount,409,'A delivery attempt already exists');
  return row;
}
const snapshot=s=>({schedule_id:s.id,scheduled_start:s.scheduled_start,scheduled_end:s.scheduled_end,status:s.status,assignment_revision:s.resource_revision});
async function notify(db,actor,before,after,reason) {
  const request=(await db.query('SELECT * FROM delivery_requests WHERE id=$1',[before.delivery_request_id])).rows[0];
  await notifyRequestAmendment(db,actor,{...request,delivery_arrangements:[snapshot(before)]},{...request,delivery_arrangements:[snapshot(after)]},'REQUEST',reason);
}

export async function correctScheduleResources(pool,actor,scheduleId,body) {
  check(actor.role==='LOGISTICS',403,'Only Logistics can use the 30-minute resource correction');
  bodyObject(body,['vehicle_id','driver_id','expected_revision','reason']);
  const vehicleId=scalarId(body.vehicle_id),driverId=scalarId(body.driver_id);
  const revision=number(body.expected_revision,'Schedule revision',1,2147483646,0),reason=text(body.reason,'Correction reason',1000);
  return transaction(pool,async db=>{
    const before=await lockSchedule(db,scheduleId);
    actor=await authorizeActor(db,actor,['LOGISTICS'],'Only Logistics can use the 30-minute resource correction');
    check(before.resource_revision===revision,409,'Schedule changed. Refresh before correcting it');
    const eligible=(await db.query(`SELECT clock_timestamp()>=created_at AND clock_timestamp()<=created_at+INTERVAL '30 minutes'
      AND clock_timestamp()<scheduled_start AS allowed FROM delivery_schedules WHERE id=$1`,[scheduleId])).rows[0].allowed;
    check(eligible,409,'The 30-minute correction window is closed or the departure has started. Request Management approval');
    check(!before.trip_id && before.transport_mode==='INTERNAL',409,'Shared-trip and outsourced arrangements require Management approval');
    // Any historical link counts, including expired/revoked links: it may already have reached a driver.
    check(!(await db.query('SELECT 1 FROM pod_links WHERE schedule_id=$1 UNION ALL SELECT 1 FROM pod_photos WHERE schedule_id=$1 LIMIT 1',[scheduleId])).rowCount,409,'A driver link or evidence exists. Request Management approval');
    check(!(await db.query("SELECT 1 FROM schedule_change_requests WHERE schedule_id=$1 AND status='PENDING'",[scheduleId])).rowCount,409,'Management is already reviewing this booking');
    check(String(before.vehicle_id)!==vehicleId || String(before.driver_id)!==driverId,422,'Choose a different driver or vehicle');
    const request=(await db.query('SELECT r.*,coalesce(b.weight_kg,r.shipment_weight_kg) AS booking_weight FROM delivery_requests r LEFT JOIN delivery_batches b ON b.id=$2 WHERE r.id=$1',[before.delivery_request_id,before.batch_id])).rows[0];
    check(request.status==='APPROVED' && !request.priority_review_required,409,'Request approval must remain valid');
    const vehicle=(await db.query('SELECT * FROM vehicles WHERE id=$1 FOR UPDATE',[vehicleId])).rows[0];
    const driver=(await db.query('SELECT * FROM app_users WHERE id=$1 FOR UPDATE',[driverId])).rows[0];
    check(vehicle?.is_active && vehicle.capacity_confirmed && vehicle.max_load_kg!=null && Number(vehicle.max_load_kg)>=Number(request.booking_weight),422,'Active vehicle with sufficient confirmed load capacity required');
    check(!request.requested_vehicle_type || request.requested_vehicle_type===vehicle.vehicle_type,422,'Vehicle type does not match request');
    check(driver?.is_active && driver.role==='DRIVER',422,'Active driver required');
    check(!await resourceConflict(db,vehicleId,driverId,before.scheduled_start,before.scheduled_end,scheduleId),409,'Vehicle or driver is already reserved during this interval');
    const after=(await db.query('UPDATE delivery_schedules SET vehicle_id=$2,driver_id=$3,resource_revision=resource_revision+1 WHERE id=$1 RETURNING *',[scheduleId,vehicleId,driverId])).rows[0];
    // Keep the confirmed allocation aligned with the corrected assignment; preserve its audit snapshot.
    const allocation=(await db.query("SELECT * FROM logistics_allocations WHERE schedule_id=$1 AND status='CONFIRMED' FOR UPDATE",[scheduleId])).rows[0];
    if(allocation) {
      const saved=(await db.query('UPDATE logistics_allocations SET details=details || $2::jsonb,version=version+1,updated_by=$3,updated_at=NOW() WHERE id=$1 RETURNING *',[allocation.id,JSON.stringify({vehicle_id:vehicleId,driver_id:driverId}),actor.id])).rows[0];
      await audit(db,actor,'allocation',allocation.id,allocation,{...saved,reason});
    }
    await audit(db,actor,'schedule',scheduleId,before,{...after,reason,action:'resource_correction'});
    await notify(db,actor,before,after,reason);
    return after;
  });
}

export async function requestScheduleRelease(pool,actor,scheduleId,body) {
  staff(actor);bodyObject(body,['reason','proposed_plan','expected_revision']);
  const reason=text(body.reason,'Adjustment reason',1000),plan=text(body.proposed_plan,'Proposed replacement arrangement',1000);
  const revision=number(body.expected_revision,'Schedule revision',1,2147483646,0);
  return transaction(pool,async db=>{
    const schedule=await lockSchedule(db,scheduleId);
    actor=await authorizeActor(db,actor,['LOGISTICS','MANAGEMENT','ADMIN'],'Operational access required');
    check(schedule.resource_revision===revision,409,'Schedule changed. Refresh before requesting approval');
    check(!(await db.query("SELECT 1 FROM schedule_change_requests WHERE schedule_id=$1 AND status='PENDING'",[scheduleId])).rowCount,409,'A Management approval request is already pending');
    const saved=(await db.query(`INSERT INTO schedule_change_requests(schedule_id,requested_by,reason,proposed_plan,schedule_snapshot)
      VALUES($1,$2,$3,$4,$5) RETURNING *`,[scheduleId,actor.id,reason,plan,JSON.stringify(schedule)])).rows[0];
    await audit(db,actor,'schedule_change',saved.id,null,saved);
    return saved;
  });
}

export async function scheduleChangeList(pool,actor,requestId=null) {
  staff(actor);
  return (await pool.query(`SELECT c.*,s.delivery_request_id,r.customer_name,r.so_number,r.po_number,r.po_numbers,u.full_name AS requester_name
    FROM schedule_change_requests c JOIN delivery_schedules s ON s.id=c.schedule_id
    JOIN delivery_requests r ON r.id=s.delivery_request_id JOIN app_users u ON u.id=c.requested_by
    WHERE ($1::bigint IS NULL OR r.id=$1) AND ($1::bigint IS NOT NULL OR c.status='PENDING') ORDER BY c.id`,[requestId])).rows;
}

export async function decideScheduleRelease(pool,actor,changeId,body) {
  check(actor.role==='MANAGEMENT',403,'Only Management can decide schedule changes; Admin cannot bypass approval');
  bodyObject(body,['decision','remarks']);
  check(['APPROVED','REJECTED'].includes(body.decision),400,'Choose APPROVED or REJECTED');
  const remarks=text(body.remarks,'Decision remarks',1000);
  return transaction(pool,async db=>{
    await db.query('SELECT pg_advisory_xact_lock($1)',[SCHEDULING_LOCK]);
    actor=await authorizeActor(db,actor,['MANAGEMENT'],'Only Management can decide schedule changes; Admin cannot bypass approval');
    const change=(await db.query('SELECT * FROM schedule_change_requests WHERE id=$1 FOR UPDATE',[changeId])).rows[0];
    check(change,404,'Schedule change not found');check(change.status==='PENDING',409,'This adjustment was already decided');
    check(String(change.requested_by)!==String(actor.id),403,'Self approval is forbidden');
    if(body.decision==='APPROVED') {
      const before=await lockSchedule(db,change.schedule_id);
      const unchanged=(await db.query('SELECT $1::jsonb=$2::jsonb AS same',[JSON.stringify(before),JSON.stringify(change.schedule_snapshot)])).rows[0].same;
      check(unchanged,409,'Booking changed since this adjustment was requested. Reject it and submit a fresh request');
      const after=(await db.query("UPDATE delivery_schedules SET status='CANCELLED',resource_revision=resource_revision+1 WHERE id=$1 RETURNING *",[before.id])).rows[0];
      await db.query('UPDATE pod_links SET revoked_at=NOW() WHERE schedule_id=$1 AND used_at IS NULL AND revoked_at IS NULL',[before.id]);
      await audit(db,actor,'schedule',before.id,before,{...after,reason:change.reason,action:'approved_release',change_request_id:change.id});
      await notify(db,actor,before,after,`${change.reason}. Management approved release for reallocation: ${change.proposed_plan}`);
    }
    const saved=(await db.query('UPDATE schedule_change_requests SET status=$2,decided_by=$3,decision_remarks=$4,decided_at=NOW() WHERE id=$1 RETURNING *',[changeId,body.decision,actor.id,remarks])).rows[0];
    await audit(db,actor,'schedule_change',changeId,change,saved);
    return saved;
  });
}
