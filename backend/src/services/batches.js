import {check} from '../errors.js';
import {authorizeActor} from '../auth.js';
import {bodyObject,scalarId,text,date,number} from '../validation.js';
import {transaction} from './deliveries.js';
import {SCHEDULING_LOCK} from './trips.js';
import {audit} from './configuration.js';
import {notifyRequestAmendment} from './requestUpdates.js';

export async function batchList(db,requestId) {
 return (await db.query(`SELECT b.*,to_char(b.requested_date,'YYYY-MM-DD') AS requested_date,
   s.id AS schedule_id,s.status AS schedule_status,s.scheduled_start,s.scheduled_end,
   CASE WHEN s.status='COMPLETED' THEN 'COMPLETED' WHEN s.status='CANCELLED' THEN 'NEEDS_RETRY' ELSE coalesce(s.status,'NOT_SCHEDULED') END AS delivery_status
   FROM delivery_batches b LEFT JOIN LATERAL (SELECT * FROM delivery_schedules WHERE batch_id=b.id ORDER BY id DESC LIMIT 1) s ON TRUE
   WHERE b.delivery_request_id=$1 AND b.status='OPEN' ORDER BY b.batch_number`,[requestId])).rows;
}
export function batchProgress(batches,schedules=[]) {
 if(!batches.length) return schedules.some(s=>s.status==='COMPLETED')?'COMPLETED':schedules.some(s=>['PLANNED','IN_PROGRESS'].includes(s.status))?'SCHEDULED':'NOT_SCHEDULED';
 const done=batches.filter(b=>b.delivery_status==='COMPLETED').length;
 return done===batches.length?'COMPLETED':done>0?'PARTIALLY_COMPLETED':batches.some(b=>['PLANNED','IN_PROGRESS'].includes(b.delivery_status))?'SCHEDULED':'NOT_SCHEDULED';
}
// Caller holds the scheduling lock. Context is loaded from the DB, never trusted
// from client-supplied weights, package data or DO numbers.
export async function batchContext(db,request,batchId) {
 if(!batchId){
   check(!request.requires_batch_plan && !(await db.query("SELECT 1 FROM delivery_batches WHERE delivery_request_id=$1 AND status='OPEN'",[request.id])).rowCount,422,'Logistics must create and select a delivery batch with a DO number');
   return null;
 }
 const batch=(await db.query("SELECT *,to_char(requested_date,'YYYY-MM-DD') AS requested_date FROM delivery_batches WHERE id=$1 AND delivery_request_id=$2 AND status='OPEN' FOR UPDATE",[scalarId(batchId),request.id])).rows[0];
 check(batch,404,'Delivery batch not found');
 check(!(await db.query("SELECT 1 FROM delivery_schedules WHERE delivery_request_id=$1 AND batch_id IS NULL AND status<>'CANCELLED'",[request.id])).rowCount,409,'Legacy booking must be resolved before batch scheduling');
 check(!(await db.query("SELECT 1 FROM delivery_schedules WHERE batch_id=$1 AND status<>'CANCELLED'",[batch.id])).rowCount,409,'This batch is already scheduled or completed');
 return batch;
}
export function batchRequest(request,batch,start) {
 if(!batch) return request;
 if(start)check(Number.isFinite(+new Date(start)),400,'Invalid schedule start');
 // A retry can run on another date. Normal trips retain the two valid slots.
 const local=start?new Date(+new Date(start)+8*3600000).toISOString():null;
 const run=local?.slice(11,16)==='10:00'?'MORNING':local?.slice(11,16)==='15:00'?'AFTERNOON':batch.preferred_run;
 return {...request,shipment_weight_kg:batch.weight_kg,packages:batch.packages,requested_date:local?.slice(0,10) ?? batch.requested_date,preferred_run:run};
}
export async function saveBatchPlan(pool,actor,requestId,body) {
 check(actor.role==='LOGISTICS',403,'Only Logistics can define delivery batches and DO numbers');
 bodyObject(body,['batches','reason','approval_instance_id','expected_batch_ids']);const reason=text(body.reason,'Batch plan reason',1000),expected=scalarId(body.approval_instance_id);
 check(Array.isArray(body.batches)&&body.batches.length>0&&body.batches.length<=50,400,'Plan between 1 and 50 batches');
 return transaction(pool,async db=>{
   await db.query('SELECT pg_advisory_xact_lock($1)',[SCHEDULING_LOCK]);
   actor=await authorizeActor(db,actor,['LOGISTICS'],'Only Logistics can define delivery batches and DO numbers');
   const request=(await db.query('SELECT * FROM delivery_requests WHERE id=$1 FOR UPDATE',[requestId])).rows[0];
   check(request,404,'Request not found');check(request.status==='APPROVED'&&!request.priority_review_required,409,'Complete all approvals before planning delivery batches');
   const approval=(await db.query('SELECT * FROM delivery_approval_instances WHERE delivery_request_id=$1 AND superseded_at IS NULL',[requestId])).rows[0];
   check(String(approval?.id)===expected&&approval.status==='APPROVED',409,'Approval changed; refresh before planning');
   check(!(await db.query("SELECT 1 FROM delivery_approval_instance_steps WHERE approval_instance_id=$1 AND is_required AND status<>'APPROVED'",[expected])).rowCount,409,'Required approvals are incomplete');
   check(request.packages?.length,422,'Logistics must record packaging before splitting delivery');
   check(!(await db.query('SELECT 1 FROM delivery_schedules WHERE delivery_request_id=$1',[requestId])).rowCount,409,'A request with delivery attempts cannot replace its batch plan; retry the existing batch');
   const totals=request.packages.map(()=>0);let weight=0;
   const plan=body.batches.map((b,index)=>{
     bodyObject(b,['do_number','weight_kg','requested_date','preferred_run','quantities']);
     const doNumber=text(b.do_number,'DO Number',100),kg=number(b.weight_kg,'Batch weight',0.01,99999999.99),day=date(b.requested_date);
     check(request.delivery_type!=='NORMAL'||['MORNING','AFTERNOON'].includes(b.preferred_run),400,'Choose a Normal departure for every batch');
     check(Array.isArray(b.quantities)&&b.quantities.length===totals.length,400,'Specify quantities for every package type');
     const packages=request.packages.flatMap((p,i)=>{const qty=number(b.quantities[i],'Package count',0,p.quantity,0);totals[i]+=qty;return qty?[{...p,quantity:qty,package_index:i}]:[];});
     check(packages.length,422,'Every batch must contain packages');
     const gross=packages.reduce((sum,p)=>sum+Math.round(Number(p.gross_weight_kg)*100)*p.quantity,0);
     check(Math.round(kg*100)>=gross,422,'Batch weight cannot be below its package gross weight');weight+=Math.round(kg*100);
     return {batch_number:index+1,do_number:doNumber,weight_kg:kg,packages,requested_date:day,preferred_run:request.delivery_type==='NORMAL'?b.preferred_run:null};
   });
   check(totals.every((qty,i)=>qty===request.packages[i].quantity),422,'Allocate all package counts exactly once across batches');
   check(weight===Math.round(Number(request.shipment_weight_kg)*100),422,'Batch weights must total the approved shipment estimate; correct the request first if its estimate is insufficient');
   check(new Set(plan.map(b=>b.do_number.toLowerCase())).size===plan.length,422,'Each batch requires a different DO Number');
   const old=await batchList(db,requestId);
   check(Array.isArray(body.expected_batch_ids ?? [])&&JSON.stringify((body.expected_batch_ids ?? []).map(scalarId))===JSON.stringify(old.map(b=>String(b.id))),409,'Batch plan changed. Refresh before replacing it');
   const numbers=plan.map(b=>b.do_number.toLowerCase());
   check(!(await db.query("SELECT 1 FROM delivery_batches WHERE status='OPEN' AND delivery_request_id<>$1 AND lower(do_number)=ANY($2::text[])",[requestId,numbers])).rowCount,409,'DO Number already belongs to another delivery batch');
   await db.query("UPDATE delivery_batches SET status='CANCELLED' WHERE delivery_request_id=$1 AND status='OPEN'",[requestId]);
   await db.query("UPDATE logistics_allocations SET status='CANCELLED' WHERE delivery_request_id=$1 AND status='DRAFT'",[requestId]);
   for(const b of plan) await db.query('INSERT INTO delivery_batches(delivery_request_id,batch_number,do_number,weight_kg,packages,requested_date,preferred_run,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[requestId,b.batch_number,b.do_number,b.weight_kg,JSON.stringify(b.packages),b.requested_date,b.preferred_run,actor.id]);
   await audit(db,actor,'delivery_batches',requestId,old,{batches:plan,reason});
   await notifyRequestAmendment(db,actor,{...request,delivery_batches:old.map(b=>({batch_number:b.batch_number,do_number:b.do_number,weight_kg:Number(b.weight_kg),requested_date:b.requested_date,preferred_run:b.preferred_run,packages:b.packages}))},{...request,delivery_batches:plan},'REQUEST',reason);
   return {batches:await batchList(db,requestId)};
 });
}

export async function cancelUnusedBatchPlan(pool,actor,requestId,body) {
 check(actor.role==='LOGISTICS',403,'Only Logistics can remove an unused plan');bodyObject(body,['reason']);const reason=text(body.reason,'Reason',1000);
 return transaction(pool,async db=>{
  await db.query('SELECT pg_advisory_xact_lock($1)',[SCHEDULING_LOCK]);
  actor=await authorizeActor(db,actor,['LOGISTICS'],'Only Logistics can remove an unused plan');
  const request=(await db.query('SELECT * FROM delivery_requests WHERE id=$1 FOR UPDATE',[requestId])).rows[0];check(request,404,'Request not found');
  check(!(await db.query('SELECT 1 FROM delivery_schedules WHERE delivery_request_id=$1',[requestId])).rowCount,409,'Keep attempted batches and their history; retry failed deliveries or request Management approval to release planned bookings');
  const old=await batchList(db,requestId);check(old.length,409,'No unused plan');
  await db.query("UPDATE logistics_allocations SET status='CANCELLED' WHERE delivery_request_id=$1 AND status='DRAFT'",[requestId]);
  await db.query("UPDATE delivery_batches SET status='CANCELLED' WHERE delivery_request_id=$1 AND status='OPEN'",[requestId]);
  await audit(db,actor,'delivery_batches',requestId,old,{reason,action:'cancel_unused_plan'});
  await notifyRequestAmendment(db,actor,{...request,delivery_batches:old.map(b=>({batch_number:b.batch_number,do_number:b.do_number}))},{...request,delivery_batches:[]},'REQUEST',reason);
  return {cancelled:true};
 });
}

export async function notifyBatchSchedule(db,actor,schedule,reason='Logistics updated the delivery arrangement',previous) {
 if(!schedule.batch_id)return;
 const request=(await db.query('SELECT * FROM delivery_requests WHERE id=$1',[schedule.delivery_request_id])).rows[0];
 const batch=(await db.query('SELECT batch_number,do_number,packages FROM delivery_batches WHERE id=$1',[schedule.batch_id])).rows[0];
 const prior=previous ?? (await db.query('SELECT * FROM delivery_schedules WHERE batch_id=$1 AND id<$2 ORDER BY id DESC LIMIT 1',[schedule.batch_id,schedule.id])).rows[0];
 const snapshot=s=>({...batch,scheduled_start:s.scheduled_start,scheduled_end:s.scheduled_end,status:s.status});
 await notifyRequestAmendment(db,actor,{...request,delivery_batches:prior?[snapshot(prior)]:[]},{...request,delivery_batches:[snapshot(schedule)]},'REQUEST',reason);
}

// Request-level completion uses all OPEN batches; legacy requests keep their
// historical single-completion semantics. Used by reporting and notifications.
export const completedRequestSql=alias=>`(CASE WHEN EXISTS(SELECT 1 FROM delivery_batches b WHERE b.delivery_request_id=${alias}.id AND b.status='OPEN') THEN NOT EXISTS(SELECT 1 FROM delivery_batches b WHERE b.delivery_request_id=${alias}.id AND b.status='OPEN' AND NOT EXISTS(SELECT 1 FROM delivery_schedules s WHERE s.batch_id=b.id AND s.status='COMPLETED')) ELSE EXISTS(SELECT 1 FROM delivery_schedules s WHERE s.delivery_request_id=${alias}.id AND s.status='COMPLETED') END)`;

export async function enrichRequests(db,rows) {
 if(!rows.length)return rows;
 const ids=rows.map(r=>r.id);
 const batches=(await db.query(`SELECT b.id,b.delivery_request_id,b.batch_number,b.do_number,b.weight_kg,b.packages,
   to_char(b.requested_date,'YYYY-MM-DD') AS requested_date,b.preferred_run,
   s.id AS schedule_id,s.scheduled_start,s.scheduled_end,s.status AS schedule_status,
   CASE WHEN s.status='COMPLETED' THEN 'COMPLETED' WHEN s.status='CANCELLED' THEN 'NEEDS_RETRY' ELSE coalesce(s.status,'NOT_SCHEDULED') END AS delivery_status
   FROM delivery_batches b LEFT JOIN LATERAL(SELECT * FROM delivery_schedules WHERE batch_id=b.id ORDER BY id DESC LIMIT 1)s ON TRUE
   WHERE b.delivery_request_id=ANY($1::bigint[]) AND b.status='OPEN' ORDER BY b.batch_number`,[ids])).rows;
 const legacy=(await db.query('SELECT id,delivery_request_id,scheduled_start,scheduled_end,status FROM delivery_schedules WHERE delivery_request_id=ANY($1::bigint[]) AND batch_id IS NULL ORDER BY id DESC',[ids])).rows;
 return rows.map(r=>{const batchesForRequest=batches.filter(b=>String(b.delivery_request_id)===String(r.id)),schedules=legacy.filter(s=>String(s.delivery_request_id)===String(r.id));
   return {...r,batches:batchesForRequest,legacy_schedules:schedules,fulfilment_status:batchProgress(batchesForRequest,schedules)};
 });
}
