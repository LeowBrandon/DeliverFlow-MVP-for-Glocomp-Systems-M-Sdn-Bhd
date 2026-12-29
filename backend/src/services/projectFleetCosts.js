import {createHash} from 'node:crypto';
import {check} from '../errors.js';
import {bodyObject,id,scalarId,number,text} from '../validation.js';
import {transaction} from './deliveries.js';
import {SCHEDULING_LOCK} from './trips.js';
import {audit} from './configuration.js';
import {notifyCostDecision} from './statusNotifications.js';

const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'
  ?Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])):value;
const fingerprint=value=>createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');

async function authorize(db,actor,roles) {
  const user=(await db.query('SELECT id,role FROM app_users WHERE id=$1 AND is_active FOR SHARE',[actor.id])).rows[0];
  check(user&&roles.includes(user.role),403,'Project cost approval action is not permitted');
  return user;
}

async function context(db,allocationId) {
  const allocation=(await db.query('SELECT * FROM logistics_allocations WHERE id=$1',[allocationId])).rows[0];
  check(allocation,404,'Allocation not found');
  const request=(await db.query('SELECT * FROM delivery_requests WHERE id=$1',[allocation.delivery_request_id])).rows[0];
  const instance=(await db.query('SELECT id,status FROM delivery_approval_instances WHERE delivery_request_id=$1 AND superseded_at IS NULL',[request.id])).rows[0];
  const batch=allocation.batch_id?(await db.query('SELECT * FROM delivery_batches WHERE id=$1',[allocation.batch_id])).rows[0]:null;
  const keys=['id','customer_name','delivery_address','so_number','po_numbers','destination_region','delivery_zone',
    'shipment_weight_kg','packages','project_details','requirements','priority','urgency'];
  const pick=(row,fields)=>Object.fromEntries(fields.map(key=>[key,row[key]??null]));
  const plan={...allocation.details};
  for(const key of ['scheduled_start','work_end','confirmed_arrival'])if(plan[key])plan[key]=new Date(plan[key]).toISOString();
  const vehicle=(await db.query('SELECT id,plate_number,vehicle_type,is_active FROM vehicles WHERE id=$1',[plan.vehicle_id??null])).rows[0]??null;
  const driver=(await db.query("SELECT id,full_name,is_active FROM app_users WHERE id=$1 AND role='DRIVER'",[plan.driver_id??null])).rows[0]??null;
  const scope={request:pick(request,keys),batch:batch?pick(batch,['id','do_number','weight_kg','packages']):null,
    approval_instance_id:instance?.id,plan,vehicle,driver};
  const occupied=(await db.query("SELECT 1 FROM delivery_schedules WHERE delivery_request_id=$1 AND batch_id IS NOT DISTINCT FROM $2 AND status<>'CANCELLED'",
    [request.id,allocation.batch_id])).rowCount;
  const available=request.delivery_type==='PROJECT'&&request.status==='APPROVED'&&!request.priority_review_required
    &&instance?.status==='APPROVED'&&String(instance.id)===String(allocation.approval_instance_id)
    &&allocation.status==='DRAFT'&&plan.transport_mode==='INTERNAL'&&!!plan.fleet_estimate
    &&vehicle?.is_active&&driver?.is_active&&!!plan.scheduled_start&&!!plan.work_end&&!!plan.confirmed_arrival
    &&new Date(plan.work_end)>new Date(plan.scheduled_start)
    &&(!request.requires_batch_plan||!!batch)&&(!batch||batch.status==='OPEN')&&!occupied;
  return {allocation,request,scope,fingerprint:fingerprint(scope),available:Boolean(available)};
}

export async function invalidateProjectFleetCosts(db,actor,allocationId) {
  const rows=(await db.query("SELECT * FROM project_fleet_cost_approvals WHERE allocation_id=$1 AND status IN ('PENDING','APPROVED') FOR UPDATE",[allocationId])).rows;
  if(!rows.length)return;
  const current=await context(db,allocationId);
  for(const row of rows)if(!current.available||row.scope_fingerprint!==current.fingerprint){
    await db.query("UPDATE project_fleet_cost_approvals SET status='SUPERSEDED' WHERE id=$1",[row.id]);
    await audit(db,actor,'project_fleet_cost',row.id,{status:row.status},{status:'SUPERSEDED',reason:'Saved delivery scope changed'});
  }
}

export async function submitProjectFleetCost(pool,actor,requestId,body) {
  bodyObject(body,['allocation_id','allocation_version']);
  const allocationId=scalarId(body.allocation_id),version=number(body.allocation_version,'Allocation version',1,2147483646,0);
  return transaction(pool,async db=>{
    await db.query('SELECT pg_advisory_xact_lock($1)',[SCHEDULING_LOCK]);
    await authorize(db,actor,['LOGISTICS']);
    const current=await context(db,allocationId);
    check(String(current.request.id)===requestId,404,'Allocation not found');
    check(current.available&&current.allocation.version===version,409,'Complete request approval and save a full Internal allocation with its fleet estimate first');
    await invalidateProjectFleetCosts(db,actor,allocationId);
    const existing=(await db.query("SELECT id FROM project_fleet_cost_approvals WHERE allocation_id=$1 AND status IN ('PENDING','APPROVED')",[allocationId])).rows[0];
    check(!existing,409,'This saved plan already has a pending or approved cost submission');
    const saved=(await db.query(`INSERT INTO project_fleet_cost_approvals
      (allocation_id,delivery_request_id,batch_id,scope_snapshot,scope_fingerprint,amount_rm,created_by)
      VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [allocationId,requestId,current.allocation.batch_id,JSON.stringify(current.scope),current.fingerprint,current.scope.plan.fleet_estimate.total_rm,actor.id])).rows[0];
    await audit(db,actor,'project_fleet_cost',saved.id,null,{status:'PENDING',allocation_id:allocationId,amount_rm:current.scope.plan.fleet_estimate.total_rm});
    return saved;
  });
}

const rowsSql=`SELECT c.*,u.full_name AS creator_name,d.full_name AS decider_name
  FROM project_fleet_cost_approvals c JOIN app_users u ON u.id=c.created_by LEFT JOIN app_users d ON d.id=c.decided_by`;

export async function projectFleetCostList(db,actor,query) {
  await authorize(db,actor,['LOGISTICS','MANAGEMENT','ADMIN']);
  bodyObject(query,['request_id','batch_id','after']);
  const requestId=query.request_id?id(query.request_id):null,batchId=query.batch_id?id(query.batch_id):null;
  const after=query.after?id(query.after):null;
  check(!batchId||requestId,400,'Batch filtering needs a request');
  const rows=(await db.query(rowsSql+` WHERE ($1::bigint IS NULL AND c.status='PENDING' OR c.delivery_request_id=$1)
    AND ($2::bigint IS NULL OR c.batch_id=$2) AND ($3::bigint IS NULL OR c.id<$3)
    ORDER BY c.id DESC LIMIT 21`,[requestId,batchId,after])).rows;
  return {approvals:rows.slice(0,20).map(({scope_fingerprint,...row})=>row),next_after:rows.length>20?rows[19].id:null};
}

export async function decideProjectFleetCost(pool,actor,costId,body) {
  bodyObject(body,['decision','remarks']);
  check(['APPROVED','REJECTED'].includes(body.decision),400,'Choose Approve or Reject');
  const remarks=body.remarks==null||body.remarks===''?null:text(body.remarks,'Decision remarks',1000);
  check(body.decision!=='REJECTED'||remarks,400,'Enter a rejection reason');
  return transaction(pool,async db=>{
    await db.query('SELECT pg_advisory_xact_lock($1)',[SCHEDULING_LOCK]);
    await authorize(db,actor,['MANAGEMENT']);
    const cost=(await db.query('SELECT * FROM project_fleet_cost_approvals WHERE id=$1 FOR UPDATE',[costId])).rows[0];
    check(cost,404,'Cost submission not found');
    check(cost.status==='PENDING',409,'This cost submission has already changed');
    check(String(cost.created_by)!==String(actor.id),403,'The submitter cannot approve their own cost submission');
    if(body.decision==='APPROVED'){
      const current=await context(db,cost.allocation_id);
      check(current.available&&current.fingerprint===cost.scope_fingerprint,409,'The saved plan changed. Logistics must submit it again');
    }
    await db.query('UPDATE project_fleet_cost_approvals SET status=$2,decided_by=$3,decided_at=NOW(),decision_remarks=$4 WHERE id=$1',
      [costId,body.decision,actor.id,remarks]);
    await audit(db,actor,'project_fleet_cost',costId,{status:'PENDING'},{status:body.decision,remarks});
    const name=(await db.query('SELECT full_name FROM app_users WHERE id=$1',[actor.id])).rows[0].full_name;
    await notifyCostDecision(db,cost,name,body.decision,remarks,'project-fleet-cost');
    return {id:costId,status:body.decision};
  });
}

export async function approvedProjectFleetCost(db,actor,allocation) {
  await authorize(db,actor,['LOGISTICS']);
  const current=await context(db,allocation.id);
  const cost=(await db.query("SELECT * FROM project_fleet_cost_approvals WHERE allocation_id=$1 AND status='APPROVED' FOR UPDATE",[allocation.id])).rows[0];
  check(cost&&current.available&&current.fingerprint===cost.scope_fingerprint,409,'Management must approve the Project / Event cost for this saved plan before booking');
  return cost;
}
