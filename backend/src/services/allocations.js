import {invalidateQuotes,approvedQuoteForBooking,useQuote} from './outsourcingQuotes.js';
import {purchaseOrderText} from './purchaseOrders.js';
import {batchContext,batchRequest,notifyBatchSchedule} from './batches.js';
import {check} from '../errors.js';
import {authorizeActor} from '../auth.js';
import {bodyObject,driverPhone,scalarId,number,scheduleInput,text} from '../validation.js';
import {transaction,scheduleInTransaction,canRead} from './deliveries.js';
import {SCHEDULING_LOCK,assignTripInTransaction} from './trips.js';
import {createLinkInTransaction} from './podLinks.js';
import {readDriverPhone} from './driverContacts.js';
import {audit} from './configuration.js';
import {outsourcingReasons} from './outsourcingReport.js';
import {fleetPricingInput,estimateOwnFleet} from './ownFleetRates.js';
import {CONFIG_LOCK} from './deliveries.js';
import {invalidateProjectFleetCosts} from './projectFleetCosts.js';

const fields=['transport_mode','external_kind','vehicle_id','driver_id','provider_code','provider_confirmed','outsourcing_reason','outsourcing_reason_category','tracking_number','external_driver_name','external_driver_phone','scheduled_start','work_end','confirmed_arrival','buffer_minutes','equipment_notes','permit_status','manpower_count','fleet_pricing'];
const optionalText=(value,name,max)=>value==null || value==='' ? null : text(value,name,max);
const iso=(value,name)=>{
  const v=optionalText(value,name,40);
  check(v===null || (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/.test(v) && Number.isFinite(+new Date(v))),400,`${name} needs a timestamp with timezone`);
  return v;
};
export function allocationInput(body) {
  bodyObject(body,fields);
  check(['INTERNAL','OUTSOURCED'].includes(body.transport_mode),400,'Choose Internal or Outsourced');
  check(body.external_kind==null || ['DRIVER','COURIER'].includes(body.external_kind),400,'Choose external driver or courier');
  check(body.provider_confirmed==null || typeof body.provider_confirmed==='boolean',400,'Provider confirmation must be boolean');
  const input={transport_mode:body.transport_mode,external_kind:body.external_kind ?? 'DRIVER',
    vehicle_id:body.vehicle_id==null||body.vehicle_id==='' ? null : scalarId(body.vehicle_id),driver_id:body.driver_id==null||body.driver_id==='' ? null : scalarId(body.driver_id),
    provider_code:optionalText(body.provider_code,'provider',60),provider_confirmed:body.provider_confirmed ?? false,
    outsourcing_reason:optionalText(body.outsourcing_reason,'Outsourcing reason',1000),outsourcing_reason_category:optionalText(body.outsourcing_reason_category,'Outsourcing reason category',40),tracking_number:optionalText(body.tracking_number,'Tracking number',200),
    external_driver_name:optionalText(body.external_driver_name,'External driver name',150),
    external_driver_phone:body.external_driver_phone ? driverPhone(body.external_driver_phone) : null,
    equipment_notes:optionalText(body.equipment_notes,'Equipment / handling notes',1000),
    scheduled_start:iso(body.scheduled_start,'Allocation start'),work_end:iso(body.work_end,'Work end'),confirmed_arrival:iso(body.confirmed_arrival,'Confirmed arrival'),
    buffer_minutes:number(body.buffer_minutes ?? 0,'Return buffer',0,1440,0),permit_status:body.permit_status ?? 'NOT_REQUIRED'};
  if(Object.hasOwn(body,'manpower_count'))input.manpower_count=body.manpower_count==null?null:number(body.manpower_count,'Confirmed manpower',0,9999,0);
  if(body.fleet_pricing!=null) {
    check(input.transport_mode==='INTERNAL',400,'Own-fleet pricing requires Internal transport');
    input.fleet_pricing=fleetPricingInput(body.fleet_pricing);
  }
  check(['NOT_REQUIRED','PENDING','APPROVED'].includes(input.permit_status),400,'Invalid permit status');
  check(input.outsourcing_reason_category===null || Object.hasOwn(outsourcingReasons,input.outsourcing_reason_category),400,'Choose a supported outsourcing reason category');
  // Hidden fields cannot carry an old assignment into the other transport mode.
  if(input.transport_mode==='INTERNAL') Object.assign(input,{provider_code:null,provider_confirmed:false,outsourcing_reason:null,outsourcing_reason_category:null,tracking_number:null,external_driver_name:null,external_driver_phone:null});
  else {input.vehicle_id=null;input.driver_id=null;if(input.external_kind==='COURIER') {input.external_driver_name=null;input.external_driver_phone=null;}}
  return input;
}
const staff=actor=>check(['LOGISTICS','MANAGEMENT','ADMIN'].includes(actor.role),403,'Resource planning role required');
async function checkDriverPhoneAvailable(db,phone,start,end) {
  if(!phone) return; // The notification precondition reports missing contact details.
  const conflict=await db.query(`SELECT 1 FROM delivery_schedules s
    LEFT JOIN driver_contacts c ON c.driver_id=s.driver_id
    WHERE coalesce(s.external_driver_phone,c.phone_e164)=$1 AND s.status<>'CANCELLED'
      AND s.scheduled_start<$3 AND s.scheduled_end>$2
    UNION ALL SELECT 1 FROM delivery_trips t JOIN driver_contacts c ON c.driver_id=t.driver_id
    WHERE c.phone_e164=$1 AND t.status='OPEN' AND t.scheduled_start<$3 AND t.scheduled_end>$2 LIMIT 1`,[phone,start,end]);
  check(!conflict.rowCount,409,'Driver phone is already assigned during this interval (Internal or Outsourced)');
}
export async function allocationDetail(db,actor,requestId) {
  const request=(await db.query('SELECT * FROM delivery_requests WHERE id=$1',[requestId])).rows[0];
  check(request && canRead(actor,request),404,'Request not found');
  staff(actor);
  const allocations=(await db.query('SELECT * FROM logistics_allocations WHERE delivery_request_id=$1 ORDER BY id DESC',[requestId])).rows;
  const notifications=(await db.query(`SELECT n.*,l.expires_at,l.used_at,l.revoked_at FROM driver_notification_previews n
    JOIN delivery_schedules s ON s.id=n.schedule_id JOIN pod_links l ON l.id=n.pod_link_id
    WHERE s.delivery_request_id=$1 ORDER BY n.id DESC`,[requestId])).rows;
  return {allocations,notifications,notification_mode:'UAT_SIMULATED'};
}
export async function saveAllocation(pool,actor,requestId,body) {
  staff(actor);bodyObject(body,['version','approval_instance_id','details','batch_id']);
  const version=number(body.version,'Draft version',0,2147483646,0),instanceId=scalarId(body.approval_instance_id);
  const input=allocationInput(body.details);
  return transaction(pool,async db=>{
    await db.query('SELECT pg_advisory_xact_lock_shared($1)',[CONFIG_LOCK]);
    await db.query('SELECT pg_advisory_xact_lock($1)',[SCHEDULING_LOCK]);
    actor=await authorizeActor(db,actor,['LOGISTICS','MANAGEMENT','ADMIN'],'Resource planning role required');
    const request=(await db.query('SELECT * FROM delivery_requests WHERE id=$1 FOR UPDATE',[requestId])).rows[0];
    check(request,404,'Request not found');check(['PENDING','APPROVED'].includes(request.status),409,'Only pending or approved requests can be planned');
    const batch=await batchContext(db,request,body.batch_id);
    if(input.fleet_pricing) input.fleet_estimate=await estimateOwnFleet(db,request.destination_region,input.fleet_pricing);
    const instance=(await db.query('SELECT id FROM delivery_approval_instances WHERE delivery_request_id=$1 AND superseded_at IS NULL',[requestId])).rows[0];
    check(String(instance?.id)===instanceId,409,'Request changed. Refresh and review the current approval requirements');
    const before=(await db.query("SELECT * FROM logistics_allocations WHERE delivery_request_id=$1 AND batch_id IS NOT DISTINCT FROM $2::bigint AND status='DRAFT' FOR UPDATE",[requestId,batch?.id ?? null])).rows[0];
    check((before?.version ?? 0)===version,409,'Draft changed. Refresh before saving');
    const saved=before ? (await db.query('UPDATE logistics_allocations SET details=$2,approval_instance_id=$3,version=version+1,updated_by=$4,updated_at=NOW() WHERE id=$1 RETURNING *',[before.id,JSON.stringify(input),instanceId,actor.id])).rows[0] :
      (await db.query('INSERT INTO logistics_allocations(delivery_request_id,approval_instance_id,details,updated_by,batch_id) VALUES($1,$2,$3,$4,$5) RETURNING *',[requestId,instanceId,JSON.stringify(input),actor.id,batch?.id ?? null])).rows[0];
    await invalidateQuotes(db,actor,saved);
    await invalidateProjectFleetCosts(db,actor,saved.id);
    await audit(db,actor,'allocation',saved.id,before ?? null,{...saved,reason:'Saved allocation draft; no resources reserved'});
    return saved;
  });
}
async function previewInTransaction(db,actor,schedule) {
  const phone=schedule.transport_mode==='OUTSOURCED' ? schedule.external_driver_phone : await readDriverPhone(db,schedule.driver_id);
  check(phone,422,'Add a valid phone number to the assigned driver before confirming');
  const recipient=driverPhone(phone);
  const link=await createLinkInTransaction(db,actor,schedule.id);
  const receipt=(await db.query(`INSERT INTO driver_notification_previews(schedule_id,pod_link_id,recipient_phone,created_by)
    VALUES($1,$2,$3,$4) RETURNING *`,[schedule.id,link.id,recipient,actor.id])).rows[0];
  // No external network call. The raw secret is returned once, never in audit/DB/logs.
  const order=(await db.query('SELECT r.so_number,r.po_number,r.po_numbers,b.do_number FROM delivery_requests r LEFT JOIN delivery_batches b ON b.id=$2 WHERE r.id=$1',[schedule.delivery_request_id,schedule.batch_id])).rows[0];
  return {...receipt,url:link.url,expires_at:link.expires_at,message:`DeliverFlow delivery DF-${String(schedule.delivery_request_id).padStart(4,'0')}\nSO: ${order.so_number ?? 'Not recorded (legacy)'} | PO: ${purchaseOrderText(order)} | DO: ${order.do_number ?? 'Not recorded (legacy)'}\nScheduled: ${new Date(schedule.scheduled_start).toLocaleString('en-MY',{timeZone:'Asia/Kuala_Lumpur'})} MYT\nView delivery and submit POD: ${link.url}`};
}
export async function regeneratePreview(pool,actor,scheduleId) {
  staff(actor);
  return transaction(pool,async db=>{
    await db.query('SELECT pg_advisory_xact_lock($1)',[SCHEDULING_LOCK]);
    actor=await authorizeActor(db,actor,['LOGISTICS','MANAGEMENT','ADMIN'],'Resource planning role required');
    const schedule=(await db.query('SELECT * FROM delivery_schedules WHERE id=$1 FOR UPDATE',[scheduleId])).rows[0];
    check(schedule,404,'Schedule not found');
    const result=await previewInTransaction(db,actor,schedule);
    await audit(db,actor,'driver_notification',result.id,null,{schedule_id:scheduleId,status:'UAT_SIMULATED',reason:'Generated replacement link; previous link revoked'});
    return result;
  });
}
// Existing shared trips keep their capacity model. Confirmation reserves one stop,
// not the whole vehicle, and generates the same UAT handoff atomically.
export async function confirmSharedAllocation(pool,actor,requestId,body) {
  staff(actor);
  return transaction(pool,async db=>{
    const schedule=await assignTripInTransaction(db,actor,requestId,body);
    actor=await authorizeActor(db,actor,['LOGISTICS','MANAGEMENT','ADMIN'],'Resource planning role required');
    const instance=(await db.query('SELECT * FROM delivery_approval_instances WHERE delivery_request_id=$1 AND superseded_at IS NULL',[requestId])).rows[0];
    check(instance?.status==='APPROVED',409,'Complete all required approvals before booking');
    check(!(await db.query("SELECT 1 FROM delivery_approval_instance_steps WHERE approval_instance_id=$1 AND is_required AND status<>'APPROVED'",[instance.id])).rowCount,409,'Required approvals are incomplete');
    const draft=(await db.query("SELECT * FROM logistics_allocations WHERE delivery_request_id=$1 AND batch_id IS NOT DISTINCT FROM $2::bigint AND status='DRAFT' FOR UPDATE",[requestId,schedule.batch_id])).rows[0];
    const details={transport_mode:'INTERNAL',trip_id:schedule.trip_id,vehicle_id:schedule.vehicle_id,driver_id:schedule.driver_id,scheduled_start:schedule.scheduled_start,work_end:schedule.scheduled_end,buffer_minutes:0,reason:'Assigned to an existing shared trip'};
    const allocation=draft ? (await db.query("UPDATE logistics_allocations SET approval_instance_id=$2,status='CONFIRMED',schedule_id=$3,details=$4,version=version+1,updated_by=$5,updated_at=NOW() WHERE id=$1 RETURNING *",[draft.id,instance.id,schedule.id,JSON.stringify(details),actor.id])).rows[0] :
      (await db.query("INSERT INTO logistics_allocations(delivery_request_id,approval_instance_id,status,schedule_id,details,updated_by,batch_id) VALUES($1,$2,'CONFIRMED',$3,$4,$5,$6) RETURNING *",[requestId,instance.id,schedule.id,JSON.stringify(details),actor.id,schedule.batch_id])).rows[0];
    await invalidateQuotes(db,actor,allocation);
    const notification=await previewInTransaction(db,actor,schedule);
    await audit(db,actor,'allocation',allocation.id,draft ?? null,{...allocation,reason:'Shared-trip confirmation; UAT notification only'});
    return {allocation,schedule,notification,notification_mode:'UAT_SIMULATED'};
  });
}
export async function confirmAllocation(pool,actor,requestId,body) {
  staff(actor);bodyObject(body,['allocation_id','version']);
  const allocationId=scalarId(body.allocation_id),version=number(body.version,'Draft version',1,2147483646,0);
  return transaction(pool,async db=>{
    await db.query('SELECT pg_advisory_xact_lock($1)',[SCHEDULING_LOCK]);
    actor=await authorizeActor(db,actor,['LOGISTICS','MANAGEMENT','ADMIN'],'Resource planning role required');
    const request=(await db.query("SELECT *,to_char(requested_date,'YYYY-MM-DD') AS requested_date FROM delivery_requests WHERE id=$1 FOR UPDATE",[requestId])).rows[0];
    check(request,404,'Request not found');check(request.status==='APPROVED',409,'Complete all required approvals before confirming a booking');
    check(!request.priority_review_required,409,'Logistics or Management must review priority and urgency before confirming');
    const draft=(await db.query('SELECT * FROM logistics_allocations WHERE id=$1 AND delivery_request_id=$2 FOR UPDATE',[allocationId,requestId])).rows[0];
    check(draft?.status==='DRAFT' && draft.version===version,409,'Draft changed or already confirmed. Refresh before confirming');
    const instance=(await db.query('SELECT * FROM delivery_approval_instances WHERE delivery_request_id=$1 AND superseded_at IS NULL',[requestId])).rows[0];
    check(instance?.status==='APPROVED' && String(instance.id)===String(draft.approval_instance_id),409,'Request changed. Save a reviewed draft against the current approval');
    check(!(await db.query("SELECT 1 FROM delivery_approval_instance_steps WHERE approval_instance_id=$1 AND is_required AND status<>'APPROVED'",[instance.id])).rowCount,409,'Required approvals are incomplete');
    const batch=await batchContext(db,request,draft.batch_id);
    const {fleet_estimate,...storedDetails}=draft.details;
    const input=allocationInput(storedDetails);
    if(fleet_estimate&&input.transport_mode==='INTERNAL')input.fleet_estimate=fleet_estimate;
    check(input.scheduled_start && input.work_end && input.confirmed_arrival,422,'Enter allocation start, work end and confirmed arrival');
    check(input.permit_status!=='PENDING',422,'Resolve the pending permit before confirming');
    check(+new Date(input.work_end)>+new Date(input.scheduled_start),422,'Work end must be after allocation start');
    check(+new Date(input.confirmed_arrival)>=+new Date(input.scheduled_start) && +new Date(input.confirmed_arrival)<=+new Date(input.work_end),422,'Confirmed arrival must fall inside the work interval');
    const end=new Date(+new Date(input.work_end)+input.buffer_minutes*60000).toISOString();
    let schedule,provider,quotation;
    if(input.transport_mode==='INTERNAL') {
      check(input.driver_id && input.vehicle_id,422,'Choose a driver and vehicle before confirming');
      await checkDriverPhoneAvailable(db,await readDriverPhone(db,input.driver_id),input.scheduled_start,end);
      schedule=await scheduleInTransaction(db,actor,requestId,{vehicle_id:input.vehicle_id,driver_id:input.driver_id,scheduled_start:input.scheduled_start,scheduled_end:end,batch_id:batch?.id},draft);
    } else {
      check(input.provider_confirmed && input.outsourcing_reason,422,'Confirm provider availability and enter the outsourcing reason');
      check(input.outsourcing_reason_category,422,'Choose an outsourcing reason category before confirming');
      provider=(await db.query("SELECT * FROM transport_services WHERE code=$1 AND code<>'OWN' AND is_active=TRUE FOR SHARE",[input.provider_code])).rows[0];
      check(provider,422,'Choose an active external transport provider');
      quotation=await approvedQuoteForBooking(db,actor,draft);
      scheduleInput({vehicle_id:'1',scheduled_start:input.scheduled_start,scheduled_end:end},batchRequest(request,batch,input.scheduled_start)); // Time validation only; no fake vehicle is stored.
      check(!(await db.query("SELECT 1 FROM delivery_schedules WHERE delivery_request_id=$1 AND ($2::bigint IS NULL OR batch_id=$2) AND status<>'CANCELLED'",[requestId,batch?.id ?? null])).rowCount,409,'Request already has a booking');
      if(input.external_kind==='DRIVER') {
        check(input.external_driver_name && input.external_driver_phone,422,'Enter the external driver name and phone');
        await checkDriverPhoneAvailable(db,input.external_driver_phone,input.scheduled_start,end);
      }
      schedule=(await db.query(`INSERT INTO delivery_schedules(delivery_request_id,scheduled_start,scheduled_end,scheduled_by,transport_mode,provider_name,external_driver_name,external_driver_phone,tracking_number,batch_id,outsourcing_quote_id)
        VALUES($1,$2,$3,$4,'OUTSOURCED',$5,$6,$7,$8,$9,$10) RETURNING *`,[requestId,input.scheduled_start,end,actor.id,provider.provider_name,input.external_driver_name,input.external_driver_phone,input.tracking_number,batch?.id ?? null,quotation.id])).rows[0];
      await useQuote(db,actor,quotation,schedule);
      await notifyBatchSchedule(db,actor,schedule,'Outsourced transport confirmed for this delivery batch');
    }
    const saved=(await db.query("UPDATE logistics_allocations SET status='CONFIRMED',schedule_id=$2,details=$3,updated_by=$4,updated_at=NOW(),version=version+1 WHERE id=$1 RETURNING *",[draft.id,schedule.id,JSON.stringify({...input,provider_snapshot:provider ?? null,...(quotation?{approved_quote:{id:quotation.id,amount_rm:quotation.amount_rm,quotation_reference:quotation.quotation_reference,valid_until:quotation.valid_until,decided_by:quotation.decided_by,decided_at:quotation.decided_at}}:{})}),actor.id])).rows[0];
    const notification=input.transport_mode==='OUTSOURCED' && input.external_kind==='COURIER' ? null : await previewInTransaction(db,actor,schedule);
    await audit(db,actor,'allocation',draft.id,draft,{...saved,reason:'Confirmed allocation; UAT notification only'});
    return {allocation:saved,schedule,notification,notification_mode:'UAT_SIMULATED'};
  });
}
