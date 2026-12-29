import {createHash,randomBytes} from 'node:crypto';
import {check} from '../errors.js';
import {bodyObject,id,scalarId,text,date,number} from '../validation.js';
import {transaction} from './deliveries.js';
import {SCHEDULING_LOCK} from './trips.js';
import {audit} from './configuration.js';
import {getObject,putObject,removeObject} from './podStorage.js';
import {detectMedia} from './podUploads.js';
import {notifyCostDecision} from './statusNotifications.js';

export const QUOTE_FILE_BYTES=10*1024*1024;
const checksum=bytes=>createHash('sha256').update(bytes).digest('hex');
const canonical=value=>Array.isArray(value)?value.map(canonical):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])])):value;
const fingerprint=value=>checksum(Buffer.from(JSON.stringify(canonical(value))));
const optional=(value,name,max)=>value==null||value===''?null:text(value,name,max);
const queryQuote=`SELECT q.*,to_char(q.valid_until,'YYYY-MM-DD') AS valid_until,(q.valid_until<(clock_timestamp() AT TIME ZONE 'Asia/Kuala_Lumpur')::date) AS expired,
 u.full_name AS creator_name,d.full_name AS decider_name FROM outsourcing_quotations q JOIN app_users u ON u.id=q.created_by LEFT JOIN app_users d ON d.id=q.decided_by`;

async function authorize(db,actor,roles=['LOGISTICS','MANAGEMENT','ADMIN']) {
 const user=(await db.query('SELECT id,role,is_active FROM app_users WHERE id=$1 FOR SHARE',[actor.id])).rows[0];check(user?.is_active&&roles.includes(user.role),403,'Quotation action is not permitted');return user;
}
const revision=value=>number(value,'Quotation revision',1,2147483646,0);
async function locked(db,actor,roles) {await db.query('SELECT pg_advisory_xact_lock($1)',[SCHEDULING_LOCK]);return authorize(db,actor,roles);}
export async function quoteContext(db,allocationId) {
 const allocation=(await db.query('SELECT * FROM logistics_allocations WHERE id=$1',[allocationId])).rows[0];check(allocation,404,'Allocation not found');
 const request=(await db.query("SELECT *,to_char(requested_date,'YYYY-MM-DD') AS requested_date FROM delivery_requests WHERE id=$1",[allocation.delivery_request_id])).rows[0];
 const batch=allocation.batch_id?(await db.query("SELECT *,to_char(requested_date,'YYYY-MM-DD') AS requested_date FROM delivery_batches WHERE id=$1 AND delivery_request_id=$2",[allocation.batch_id,request.id])).rows[0]:null;
 const current=(await db.query('SELECT id FROM delivery_approval_instances WHERE delivery_request_id=$1 AND superseded_at IS NULL',[request.id])).rows[0];
 const provider=(await db.query("SELECT code,category,provider_name,is_active FROM transport_services WHERE code=$1 AND code<>'OWN'",[allocation.details.provider_code])).rows[0]??null;
 const requestKeys=['id','so_number','po_numbers','customer_name','delivery_address','customer_contact_name','customer_contact_phone','delivery_type','requested_date','preferred_run','delivery_zone','destination_region','destination_country','delivery_locality','shipment_weight_kg','packages','project_details','requested_vehicle_type','priority','urgency','requirements'];
 const planKeys=['transport_mode','external_kind','provider_code','scheduled_start','work_end','confirmed_arrival','buffer_minutes','equipment_notes','manpower_count','outsourcing_reason_category','outsourcing_reason'];
 const batchKeys=['id','batch_number','do_number','requested_date','preferred_run','weight_kg','packages'];
 const pick=(row,keys)=>Object.fromEntries(keys.map(key=>[key,row?.[key]??null]));
 const plan=pick(allocation.details,planKeys);for(const key of ['scheduled_start','work_end','confirmed_arrival'])if(plan[key]&&Number.isFinite(+new Date(plan[key])))plan[key]=new Date(plan[key]).toISOString();
 const scope={request:pick(request,requestKeys),batch:batch?pick(batch,batchKeys):null,approval_instance_id:current?.id??null,provider,plan};
 const timing=plan.scheduled_start&&plan.work_end&&plan.confirmed_arrival&&new Date(plan.work_end)>new Date(plan.scheduled_start)&&new Date(plan.confirmed_arrival)>=new Date(plan.scheduled_start)&&new Date(plan.confirmed_arrival)<=new Date(plan.work_end);
 const occupied=(await db.query("SELECT 1 FROM delivery_schedules WHERE delivery_request_id=$1 AND ($2::bigint IS NULL OR batch_id=$2) AND status<>'CANCELLED' LIMIT 1",[request.id,allocation.batch_id])).rowCount>0;
 const available=!occupied&&timing&&allocation.status==='DRAFT'&&allocation.details.transport_mode==='OUTSOURCED'&&Boolean(allocation.details.outsourcing_reason_category)&&Boolean(allocation.details.outsourcing_reason)&&['PENDING','APPROVED'].includes(request.status)&&(!request.requires_batch_plan||Boolean(batch))&&(!allocation.batch_id||batch?.status==='OPEN')&&provider?.is_active&&String(current?.id)===String(allocation.approval_instance_id);
 return {allocation,request,batch,provider,scope,fingerprint:fingerprint(scope),available:Boolean(available)};
}
async function quoteRow(db,quoteId,lock=false) {
 const q=(await db.query(queryQuote+' WHERE q.id=$1'+(lock?' FOR UPDATE OF q':''),[quoteId])).rows[0];check(q,404,'Quotation not found');return q;
}
const safeFileFields='f.id,f.quotation_id,f.original_filename,f.mime_type,f.byte_size,f.uploaded_by,f.created_at,u.full_name AS uploader_name';
async function files(db,quoteId){return (await db.query(`SELECT ${safeFileFields} FROM outsourcing_quotation_files f JOIN app_users u ON u.id=f.uploaded_by WHERE f.quotation_id=$1 ORDER BY f.id`,[quoteId])).rows;}
export async function quoteDetail(db,actor,quoteId) {
 await authorize(db,actor);const q=await quoteRow(db,quoteId),context=await quoteContext(db,q.allocation_id);
 const matches=context.available&&context.fingerprint===q.scope_fingerprint;
 const {scope_fingerprint,...safe}=q;return {...safe,current_scope_matches:matches,usable:q.status==='APPROVED'&&!q.expired&&matches,files:await files(db,quoteId)};
}
export async function listQuotes(db,actor,query) {
 await authorize(db,actor);bodyObject(query,['request_id','batch_id','allocation_id','after','limit']);
 const allocationId=query.allocation_id?id(query.allocation_id):null;
 const requestId=query.request_id?id(query.request_id):null,batchId=query.batch_id?id(query.batch_id):null,after=query.after?id(query.after):null;
 check(!batchId||requestId,400,'Batch filtering requires a request');const limit=query.limit===undefined?20:Number(query.limit);check(query.limit===undefined||typeof query.limit==='string'&&/^(?:[1-9]\d?|100)$/.test(query.limit),400,'Limit must be 1–100');
 const rows=(await db.query(`SELECT q.id,q.allocation_id,q.delivery_request_id,q.batch_id,q.previous_quote_id,q.amount_rm,q.quotation_reference,q.status,q.revision,q.created_at,q.decided_at,q.decision_remarks,q.used_schedule_id,
 to_char(q.valid_until,'YYYY-MM-DD') AS valid_until,(q.valid_until<(clock_timestamp() AT TIME ZONE 'Asia/Kuala_Lumpur')::date) AS expired,
 r.customer_name,b.do_number,q.scope_snapshot->'provider'->>'provider_name' AS provider_name,u.full_name AS creator_name,d.full_name AS decider_name
 FROM outsourcing_quotations q JOIN delivery_requests r ON r.id=q.delivery_request_id LEFT JOIN delivery_batches b ON b.id=q.batch_id JOIN transport_services p ON p.code=q.provider_code
 JOIN app_users u ON u.id=q.created_by LEFT JOIN app_users d ON d.id=q.decided_by
 WHERE ($1::bigint IS NULL AND q.status='PENDING' OR q.delivery_request_id=$1) AND ($2::bigint IS NULL OR q.batch_id=$2) AND ($3::bigint IS NULL OR q.id<$3) AND ($5::bigint IS NULL OR q.allocation_id=$5) ORDER BY q.id DESC LIMIT $4`,[requestId,batchId,after,limit+1,allocationId])).rows;
 return {quotes:rows.slice(0,limit),next_after:rows.length>limit?rows[limit-1].id:null};
}
export async function createQuote(pool,actor,requestId,body) {
 bodyObject(body,['allocation_id','allocation_version','expected_quote_id','amount_rm','quotation_reference','valid_until','notes']);
 const allocationId=scalarId(body.allocation_id),version=number(body.allocation_version,'Allocation version',1,2147483646,0),expected=body.expected_quote_id==null?null:scalarId(body.expected_quote_id);
 check(typeof body.amount_rm==='string'&&/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/.test(body.amount_rm),400,'Enter a nonnegative RM quotation amount with at most two decimals');
 const until=date(body.valid_until),reference=optional(body.quotation_reference,'Quotation reference',150),notes=optional(body.notes,'Quotation notes',1000);
 return transaction(pool,async db=>{
  await locked(db,actor,['LOGISTICS']);const context=await quoteContext(db,allocationId);
  check(context.allocation.delivery_request_id===requestId,404,'Allocation not found');check(context.available&&context.allocation.version===version,409,'Save and refresh the current outsourced allocation before quoting');
  const valid=(await db.query("SELECT $1::date>=(clock_timestamp() AT TIME ZONE 'Asia/Kuala_Lumpur')::date AS valid",[until])).rows[0].valid;check(valid,422,'Quotation validity date has already passed');
  const last=(await db.query('SELECT * FROM outsourcing_quotations WHERE allocation_id=$1 ORDER BY id DESC LIMIT 1 FOR UPDATE',[allocationId])).rows[0];check(String(last?.id??'')===String(expected??''),409,'Quotation history changed. Refresh before submitting another proposal');
  const old=(await db.query("UPDATE outsourcing_quotations SET status='SUPERSEDED',revision=revision+1 WHERE allocation_id=$1 AND status IN ('PENDING','APPROVED') RETURNING id",[allocationId])).rows;
  const saved=(await db.query(`INSERT INTO outsourcing_quotations(allocation_id,delivery_request_id,batch_id,approval_instance_id,previous_quote_id,provider_code,amount_rm,quotation_reference,valid_until,notes,scope_snapshot,scope_fingerprint,created_by)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,[allocationId,requestId,context.batch?.id??null,context.allocation.approval_instance_id,last?.id??null,context.provider.code,body.amount_rm,reference,until,notes,JSON.stringify(context.scope),context.fingerprint,actor.id])).rows[0];
  await audit(db,actor,'outsourcing_quote',saved.id,null,{...saved,allocation_id:allocationId,amount_rm:body.amount_rm,previous_quote_id:last?.id??null,superseded_quote_ids:old.map(q=>q.id)});
  return {id:saved.id};
 });
}
export async function invalidateQuotes(db,actor,allocation) {
 const candidates=(await db.query("SELECT id,status,scope_fingerprint FROM outsourcing_quotations WHERE allocation_id=$1 AND status IN ('PENDING','APPROVED') FOR UPDATE",[allocation.id])).rows;
 if(!candidates.length)return;
 const current=await quoteContext(db,allocation.id);
 for(const q of candidates)if(q.scope_fingerprint!==current.fingerprint){await db.query("UPDATE outsourcing_quotations SET status='SUPERSEDED',revision=revision+1 WHERE id=$1",[q.id]);await audit(db,actor,'outsourcing_quote',q.id,{id:q.id,status:q.status},{status:'SUPERSEDED',reason:'Commercial scope changed'});}
}
async function verifyFiles(db,quoteId) {
 for(const file of (await db.query('SELECT storage_ref,sha256,byte_size FROM outsourcing_quotation_files WHERE quotation_id=$1',[quoteId])).rows){let bytes;try{bytes=await getObject(file.storage_ref);}catch{check(false,409,'Quotation attachment is unavailable. Restore it or submit a new quotation');}check(bytes.length===file.byte_size&&checksum(bytes)===file.sha256,409,'Quotation attachment failed its integrity check');}
}
export async function decideQuote(pool,actor,quoteId,body) {
 bodyObject(body,['decision','remarks','expected_revision']);check(['APPROVED','REJECTED'].includes(body.decision),400,'Choose APPROVED or REJECTED');const expected=revision(body.expected_revision),remarks=body.decision==='REJECTED'?text(body.remarks,'Rejection reason',1000):optional(body.remarks,'Approval remarks',1000);
 return transaction(pool,async db=>{
  await locked(db,actor,['MANAGEMENT']);const q=await quoteRow(db,quoteId,true);check(q.status==='PENDING'&&q.revision===expected,409,'Quotation changed or was already decided. Refresh and review it');check(q.created_by!==String(actor.id),403,'Self approval is forbidden');
  if(body.decision==='APPROVED'){const current=await quoteContext(db,q.allocation_id);check(!q.expired,409,'Expired quotations cannot be approved');check(current.available&&current.fingerprint===q.scope_fingerprint,409,'Quotation scope changed. Logistics must submit a fresh quotation');await verifyFiles(db,quoteId);}
  const saved=(await db.query(`UPDATE outsourcing_quotations SET status=$2,decided_by=$3,decided_at=clock_timestamp(),decision_remarks=$4,revision=revision+1 WHERE id=$1 AND (NOT $5::boolean OR valid_until>=(clock_timestamp() AT TIME ZONE 'Asia/Kuala_Lumpur')::date) RETURNING id,status`,[quoteId,body.decision,actor.id,remarks,body.decision==='APPROVED'])).rows[0];check(saved,409,'Quotation expired before the decision was saved');await audit(db,actor,'outsourcing_quote',quoteId,{status:q.status,revision:q.revision},{...saved,remarks});
  const name=(await db.query('SELECT full_name FROM app_users WHERE id=$1',[actor.id])).rows[0].full_name;
  await notifyCostDecision(db,q,name,body.decision,remarks,'outsourcing-quote');return saved;
 });
}
// Called with the shared scheduling lock, before any external reservation/link.
export async function approvedQuoteForBooking(db,actor,allocation) {
 await authorize(db,actor,['LOGISTICS']);const q=(await db.query(queryQuote+" WHERE q.allocation_id=$1 AND q.status='APPROVED' FOR UPDATE OF q",[allocation.id])).rows[0];check(q,409,'Management must approve a quotation before this outsourced booking can be confirmed');
 const current=await quoteContext(db,allocation.id);check(!q.expired,409,'Approved quotation expired. Submit a new quotation for Management approval');check(current.available&&current.fingerprint===q.scope_fingerprint,409,'Approved quotation no longer matches the provider or delivery scope. Submit a new quotation');await verifyFiles(db,q.id);return q;
}
export async function useQuote(db,actor,quote,schedule) {
 const saved=(await db.query("UPDATE outsourcing_quotations SET status='USED',used_schedule_id=$2,used_at=clock_timestamp(),revision=revision+1 WHERE id=$1 AND status='APPROVED' AND valid_until>=(clock_timestamp() AT TIME ZONE 'Asia/Kuala_Lumpur')::date RETURNING id,status",[quote.id,schedule.id])).rows[0];check(saved,409,'Quotation expired or was already used');await audit(db,actor,'outsourcing_quote',quote.id,{status:'APPROVED'},{...saved,schedule_id:schedule.id});
}

function fileInput(bytes,filename) {
 check(Buffer.isBuffer(bytes)&&bytes.length>0,400,'A quotation file is required');check(bytes.length<=QUOTE_FILE_BYTES,413,'Quotation files must be at most 10 MB');
 const photo=detectMedia(bytes),pdf=/^%PDF-[12]\.\d/.test(bytes.subarray(0,8).toString('ascii'))&&/%%EOF\s*$/.test(bytes.subarray(-1024).toString('latin1'));
 check(photo?.kind==='PHOTO'||pdf,415,'Quotation attachments must be PDF, JPEG or PNG');const name=text(filename,'File name',150);check(!/[\\/\x00-\x1f]/.test(name),400,'Use a file name without folders or control characters');return {name,mime:pdf?'application/pdf':photo.mime,extension:pdf?'pdf':photo.extension};
}
export async function uploadQuoteFile(pool,actor,quoteId,expected,bytes,filename) {
 expected=revision(expected);const input=fileInput(bytes,filename);
 return transaction(pool,async db=>{
  await locked(db,actor,['LOGISTICS']);const q=await quoteRow(db,quoteId,true);check(q.status==='PENDING'&&!q.expired&&q.revision===expected,409,'Quotation changed, expired or is already decided. Refresh before uploading');
  const current=await quoteContext(db,q.allocation_id);check(current.available&&current.fingerprint===q.scope_fingerprint,409,'Quotation scope changed. Submit a fresh quotation');const existing=(await db.query('SELECT sha256 FROM outsourcing_quotation_files WHERE quotation_id=$1',[quoteId])).rows;check(existing.length<5,409,'Use at most five quotation files');const sha=checksum(bytes);check(!existing.some(f=>f.sha256===sha),409,'This file is already attached');
  const storage=await putObject(`quotations/quote-${quoteId}/${randomBytes(16).toString('hex')}.${input.extension}`,bytes);
  const file=(await db.query(`INSERT INTO outsourcing_quotation_files(quotation_id,storage_ref,original_filename,mime_type,byte_size,sha256,uploaded_by) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,quotation_id,original_filename,mime_type,byte_size`,[quoteId,storage,input.name,input.mime,bytes.length,sha,actor.id])).rows[0];await db.query('UPDATE outsourcing_quotations SET revision=revision+1 WHERE id=$1',[quoteId]);await audit(db,actor,'quotation_file',file.id,null,file);return file;
 });
}
export async function deleteQuoteFile(pool,actor,quoteId,fileId,body) {
 bodyObject(body,['expected_revision']);const expected=revision(body.expected_revision);
 const file=await transaction(pool,async db=>{
  await locked(db,actor,['LOGISTICS']);const q=await quoteRow(db,quoteId,true);check(q.status==='PENDING'&&q.revision===expected,409,'Only pending quotation files may be removed; refresh first');const file=(await db.query('SELECT * FROM outsourcing_quotation_files WHERE id=$1 AND quotation_id=$2 FOR UPDATE',[fileId,quoteId])).rows[0];check(file,404,'Quotation file not found');await db.query('DELETE FROM outsourcing_quotation_files WHERE id=$1',[fileId]);await db.query('UPDATE outsourcing_quotations SET revision=revision+1 WHERE id=$1',[quoteId]);await audit(db,actor,'quotation_file',fileId,{quotation_id:quoteId,original_filename:file.original_filename,mime_type:file.mime_type,byte_size:file.byte_size},{removed:true});return file;
 });await removeObject(file.storage_ref).catch(()=>console.warn('Pending quotation file cleanup failed'));return {removed:true};
}
export async function readQuoteFile(db,actor,quoteId,fileId) {
 await authorize(db,actor);const file=(await db.query('SELECT * FROM outsourcing_quotation_files WHERE id=$1 AND quotation_id=$2',[fileId,quoteId])).rows[0];check(file,404,'Quotation file not found');let bytes;try{bytes=await getObject(file.storage_ref);}catch{check(false,404,'Quotation file is unavailable');}check(bytes.length===file.byte_size&&checksum(bytes)===file.sha256,409,'Quotation attachment failed its integrity check');return {bytes,mime:file.mime_type,filename:`quotation-${quoteId}-${fileId}.${file.mime_type==='application/pdf'?'pdf':file.mime_type==='image/png'?'png':'jpg'}`};
}
