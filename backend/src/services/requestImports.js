import {randomUUID,createHash} from 'node:crypto';
import {check,HttpError} from '../errors.js';
import {bodyObject,text} from '../validation.js';
import {transaction,CONFIG_LOCK,previewSubmission,submitInTransaction} from './deliveries.js';
import {audit} from './configuration.js';
import {readImportFile} from './requestImportFile.js';

const roles=['SALES','PROCUREMENT','PRODUCT'];
const key=value=>String(value??'').trim().toLowerCase();
const hash=value=>createHash('sha256').update(typeof value==='string'?value:JSON.stringify(value)).digest('hex');
async function requester(db,actor) {
  const user=(await db.query('SELECT id,role,is_active FROM app_users WHERE id=$1 FOR SHARE',[actor.id])).rows[0];
  check(user?.is_active&&roles.includes(user.role),403,'Only active Sales, Procurement and Product users can import their requests');
  return {...actor,role:user.role};
}

function rowPayload(values,regions) {
  const type=values.delivery_type.toUpperCase();check(['NORMAL','PROJECT'].includes(type),400,'Delivery type must be NORMAL or PROJECT');
  const matches=regions.filter(r=>key(r.name)===key(values.destination_region));check(matches.length===1,422,'Choose an active destination state / region from Business details');
  check(/^\d+(\.\d{1,2})?$/.test(values.estimated_weight_kg),400,'Estimated weight must be a positive kg value with at most two decimals');
  const request={so_number:values.so_number,po_numbers:values.glocomp_purchase_orders?values.glocomp_purchase_orders.split(';').map(v=>v.trim()).filter(Boolean):[],
    customer_name:values.customer_name,delivery_address:values.delivery_address,customer_contact_phone:values.contact_phone,
    delivery_type:type,requested_date:values.requested_delivery_date,shipment_weight_kg:Number(values.estimated_weight_kg),destination_region:matches[0].name};
  for(const [from,to] of [['contact_name','customer_contact_name'],['delivery_locality','delivery_locality'],['destination_country','destination_country'],['requirements','requirements']])if(values[from])request[to]=values[from];
  if(type==='NORMAL') {
    request.preferred_run=({MORNING:'MORNING','10:00':'MORNING','10:00 AM':'MORNING', '10AM':'MORNING',AFTERNOON:'AFTERNOON','15:00':'AFTERNOON','3:00 PM':'AFTERNOON','3PM':'AFTERNOON'})[values.departure.toUpperCase()];
    check(request.preferred_run,400,'Normal departure must be MORNING (10AM) or AFTERNOON (3PM)');
  } else {
    check(!values.departure,400,'Leave departure blank for Project / Event; Logistics schedules its flexible time');
    const access=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}$/.test(value)?value.replace(' ','T')+':00+08:00':value;
    check(!values.requested_manpower||/^(?:0|[1-9]\d{0,3})$/.test(values.requested_manpower),400,'Requested manpower must be a whole number from 0 to 9999');
    request.project_details={site_name:values.project_site_name,access_start:access(values.project_access_start),access_end:access(values.project_access_end),requested_manpower:values.requested_manpower?Number(values.requested_manpower):null,requested_equipment:values.requested_equipment||null};
  }
  if(type==='NORMAL')check(!['project_site_name','project_access_start','project_access_end','requested_manpower','requested_equipment'].some(key=>values[key]),400,'Leave Project site columns blank for Normal deliveries');
  return request;
}

const publicRows=rows=>rows.map(({row,reference,request,estimate,zone,approval_roles,warnings,errors})=>({row,reference,request,estimate,zone,approval_roles,warnings,errors}));
const digest=prepared=>hash(prepared);

export async function previewImport(pool,actor,bytes,filename) {
  check(roles.includes(actor.role),403,'Requester import access required');
  const name=text(filename,'File name',150);check(!/[\\/\x00-\x1f]/.test(name),400,'Use a file name without folders or control characters');
  const source=await readImportFile(bytes,name);
  return transaction(pool,async db=>{
    await db.query('SELECT pg_advisory_xact_lock_shared($1)',[CONFIG_LOCK]);const user=await requester(db,actor);
    const regions=(await db.query('SELECT name FROM delivery_regions WHERE is_active=TRUE')).rows;
    const frequencies=new Map();for(const row of source){const ref=key(row.values.import_reference);frequencies.set(ref,(frequencies.get(ref)??0)+1);}
    const rows=[],prepared=[],similar=new Map();
    for(const sourceRow of source) {
      const row={row:sourceRow.row,reference:sourceRow.values.import_reference,request:null,estimate:null,zone:null,approval_roles:[],warnings:[],errors:sourceRow.error?[sourceRow.error]:[]};
      if(!row.errors.length)try {
        row.reference=text(row.reference,'Import reference',100);
        check(frequencies.get(key(row.reference))===1,422,'Import reference is repeated in this file');
        check(!(await db.query('SELECT 1 FROM delivery_request_import_rows WHERE actor_id=$1 AND reference_key=$2',[user.id,key(row.reference)])).rowCount,422,'Import reference was already imported by your account');
        row.request=rowPayload(sourceRow.values,regions);
        const preview=await previewSubmission(db,user,row.request);prepared.push(preview);
        row.request.po_numbers=preview.input.po_numbers;
        row.estimate=preview.cost;row.zone=preview.input.delivery_zone;row.approval_roles=preview.workflow.steps.filter(s=>s.is_required).map(s=>s.approver_role);
        const signature=hash([key(row.request.so_number),key(row.request.delivery_address),row.request.requested_date,row.request.delivery_type,row.request.preferred_run??null]);
        if(similar.has(signature))row.warnings.push(`Similar SO, address and date to row ${similar.get(signature)}. Check whether this is an intentional split delivery.`);else similar.set(signature,row.row);
        const existing=(await db.query(`SELECT id FROM delivery_requests WHERE requested_by=$1 AND lower(btrim(so_number))=$2
          AND lower(btrim(delivery_address))=$3 AND requested_date=$4 AND delivery_type=$5 ORDER BY id LIMIT 1`,[user.id,key(row.request.so_number),key(row.request.delivery_address),row.request.requested_date,row.request.delivery_type])).rows[0];
        if(existing)row.warnings.push(`Similar to your request DF-${String(existing.id).padStart(4,'0')}. Check whether this is an intentional additional delivery.`);
      } catch(error) {
        if(error.status&&error.status<500)row.errors.push(error.message);else throw error;
      }
      rows.push(row);
    }
    if(rows.some(row=>row.errors.length))return {preview_id:null,filename:name,can_import:false,rows:publicRows(rows),row_count:rows.length};
    const id=randomUUID();
    const saved=(await db.query(`INSERT INTO delivery_request_imports(id,actor_id,filename,file_sha256,config_signature,preview_rows,expires_at)
      VALUES($1,$2,$3,$4,$5,$6,clock_timestamp()+INTERVAL '30 minutes') RETURNING expires_at`,[id,user.id,name,createHash('sha256').update(bytes).digest('hex'),digest(prepared),JSON.stringify(rows)])).rows[0];
    return {preview_id:id,filename:name,can_import:true,rows:publicRows(rows),row_count:rows.length,expires_at:saved.expires_at};
  });
}

function importId(value){check(typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(value),400,'Invalid import ID');return value;}
async function ownImport(db,actor,id,lock=false) {
  const row=(await db.query(`SELECT *,expires_at>clock_timestamp() AS live FROM delivery_request_imports WHERE id=$1 AND actor_id=$2${lock?' FOR UPDATE':''}`,[importId(id),actor.id])).rows[0];
  check(row,404,'Import not found');return row;
}
export async function confirmImport(pool,actor,id,body) {
  bodyObject(body??{},[]);
  return transaction(pool,async db=>{
    await db.query('SELECT pg_advisory_xact_lock_shared($1)',[CONFIG_LOCK]);
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('request-import:'||$1::text,0))",[actor.id]);
    const user=await requester(db,actor),batch=await ownImport(db,user,id,true);
    if(batch.confirmed_at)return {import_id:batch.id,confirmed_at:batch.confirmed_at,receipt:batch.receipt,replayed:true};
    check(batch.live,409,'Preview expired. Upload and preview the file again');
    const prepared=[];
    for(const row of batch.preview_rows) {
      check(!(await db.query('SELECT 1 FROM delivery_request_import_rows WHERE actor_id=$1 AND reference_key=$2',[user.id,key(row.reference)])).rowCount,409,'An import reference was already used. Preview the file again');
      try {prepared.push(await previewSubmission(db,user,row.request));}
      catch(error){if(error.status&&error.status<500)throw new HttpError(409,'Validation or business rules changed. Preview the file again');throw error;}
    }
    check(digest(prepared)===batch.config_signature,409,'Pricing, approval rules, policies or destination mapping changed. Preview the file again');
    const receipt=[];
    for(const row of batch.preview_rows) {
      const result=await submitInTransaction(db,user,row.request);
      await db.query('INSERT INTO delivery_request_import_rows(batch_id,actor_id,import_reference,source_row,request_id) VALUES($1,$2,$3,$4,$5)',[batch.id,user.id,row.reference,row.row,result.request.id]);
      receipt.push({row:row.row,import_reference:row.reference,request_id:result.request.id,request_number:'DF-'+String(result.request.id).padStart(4,'0'),status:result.request.status});
    }
    const saved=(await db.query('UPDATE delivery_request_imports SET confirmed_at=clock_timestamp(),receipt=$2 WHERE id=$1 RETURNING confirmed_at',[batch.id,JSON.stringify(receipt)])).rows[0];
    await audit(db,user,'request_import',batch.id,null,{filename:batch.filename,file_sha256:batch.file_sha256,row_count:receipt.length,receipt});
    return {import_id:batch.id,confirmed_at:saved.confirmed_at,receipt,replayed:false};
  });
}
export async function importHistory(pool,actor) {
  return (await pool.query(`SELECT id,filename,created_at,expires_at,confirmed_at,jsonb_array_length(preview_rows) AS row_count,receipt
    FROM delivery_request_imports WHERE actor_id=$1 ORDER BY created_at DESC LIMIT 50`,[actor.id])).rows;
}
export async function importDetail(pool,actor,id) {
  const batch=await ownImport(pool,actor,id);
  return {preview_id:batch.id,filename:batch.filename,expires_at:batch.expires_at,confirmed_at:batch.confirmed_at,receipt:batch.receipt,
    can_import:batch.live&&!batch.confirmed_at,rows:publicRows(batch.preview_rows),row_count:batch.preview_rows.length};
}
