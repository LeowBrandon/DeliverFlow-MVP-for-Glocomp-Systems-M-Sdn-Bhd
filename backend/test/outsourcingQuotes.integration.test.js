import {PDFDocument} from 'pdfkit';
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import pg from 'pg';
import pool from '../src/config/db.js';
import {createApp} from '../server.js';
import {hashToken} from '../src/auth.js';
import {png} from './helpers/podEvidence.js';
import {decideQuote} from '../src/services/outsourcingQuotes.js';

test('Outsourcing quotations: Management gate, snapshots, expiry, attachments and atomic booking',{timeout:120000},async t=>{
 const schema=`df_quotes_${Date.now()}_${randomBytes(3).toString('hex')}`;let db,server;
 try{
  await pool.query(`CREATE SCHEMA ${schema}`);console.log('Quotation test schema retained:',schema);
  db=new pg.Pool({...pool.options,password:pool.options.password,options:`-c search_path=${schema}`});
  const dir=new URL('../../database/migrations/',import.meta.url);for(const file of (await readdir(dir)).filter(f=>/^\d{3}_.+\.sql$/.test(f)).sort())await db.query(await readFile(new URL(file,dir),'utf8'));
  await db.query(await readFile(new URL('../../database/seeds/001_demo_approval_workflows.sql',import.meta.url),'utf8'));
  const users={},tokens={};for(const role of ['SALES','PROCUREMENT','PRODUCT','LOGISTICS','MANAGEMENT','ADMIN','DRIVER']){
   users[role]=(await db.query('INSERT INTO app_users(full_name,email,role) VALUES($1,$2,$1) RETURNING id',[role,role+'@quotation.test.invalid'])).rows[0].id;
   tokens[role]=randomBytes(32).toString('hex');await db.query("INSERT INTO api_access_tokens(user_id,token_hash,expires_at) VALUES($1,$2,NOW()+INTERVAL '1 hour')",[users[role],hashToken(tokens[role])]);
  }
  server=createApp(db).listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const root=`http://127.0.0.1:${server.address().port}/api`;
  const send=(role,method,path,body)=>fetch(root+path,{method,headers:{...(role?{Authorization:`Bearer ${tokens[role]}`} : {}),'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  async function call(role,method,path,body,expected=200){const res=await send(role,method,path,body),data=await res.json();assert.equal(res.status,expected,`${method} ${path}: ${data.error??res.status}`);return data;}
  const get=id=>call('LOGISTICS','GET','/outsourcing-quotes/'+id);
  let serial=0;
  async function fixture({type='PROJECT',status='APPROVED',batches=false}={}){
   const n=++serial,r=(await db.query(`INSERT INTO delivery_requests(requested_by,customer_name,delivery_address,delivery_type,requested_date,preferred_run,status,shipment_weight_kg,so_number,po_numbers,estimated_cost_rm,packages,requires_batch_plan,priority_review_required)
    VALUES($1,'Synthetic quoted customer','Synthetic quoted destination',$2::text,'2039-05-01',CASE WHEN $2::text='NORMAL' THEN 'MORNING' ELSE NULL END,$3,2,$4,$5,300,'[{"unit":"BX","quantity":2,"gross_weight_kg":1}]',$6,FALSE) RETURNING *`,[users.SALES,type,status,'SO-QUOTE-'+n,['PO-QUOTE-A','PO-QUOTE-B'],batches])).rows[0];
   const workflow=(await db.query('SELECT id FROM approval_workflows ORDER BY id LIMIT 1')).rows[0];
   const approval=(await db.query(`INSERT INTO delivery_approval_instances(delivery_request_id,source_workflow_id,workflow_name_snapshot,conditions_snapshot,request_snapshot,status)
    VALUES($1,$2,'Synthetic approved request','{}',$3,$4) RETURNING id`,[r.id,workflow.id,JSON.stringify({so_number:r.so_number}),status==='APPROVED'?'APPROVED':'PENDING'])).rows[0].id;
   await db.query("INSERT INTO delivery_approval_instance_steps(approval_instance_id,step_order,approver_role,is_required,status) VALUES($1,1,'LOGISTICS',TRUE,$2)",[approval,status==='APPROVED'?'APPROVED':'READY']);
   const plans=[];for(let i=0;i<(batches?2:1);i++){
    const batch=batches?(await db.query(`INSERT INTO delivery_batches(delivery_request_id,batch_number,do_number,weight_kg,packages,requested_date,preferred_run,created_by)
      VALUES($1,$2,$3,1,'[{"unit":"BX","quantity":1,"gross_weight_kg":1}]','2039-05-01',$4,$5) RETURNING id`,[r.id,i+1,'DO-QUOTE-'+n+'-'+(i+1),type==='NORMAL'?'MORNING':null,users.LOGISTICS])).rows[0].id:null;
    const details={transport_mode:'OUTSOURCED',external_kind:'COURIER',provider_code:'LOCAL_LINECLEAR',provider_confirmed:true,outsourcing_reason_category:'VEHICLE_UNAVAILABLE',outsourcing_reason:'Synthetic own fleet unavailable',scheduled_start:'2039-05-01T10:00:00+08:00',work_end:'2039-05-01T12:00:00+08:00',confirmed_arrival:'2039-05-01T11:00:00+08:00',buffer_minutes:0,permit_status:'NOT_REQUIRED'};
    const draft=await call('LOGISTICS','PUT',`/requests/${r.id}/allocation`,{version:0,approval_instance_id:approval,details,...(batch?{batch_id:batch}:{})});plans.push(draft);
   }
   return {r,approval,plans,d:plans[0]};
  }
  const list=d=>call('LOGISTICS','GET',`/outsourcing-quotes?request_id=${d.delivery_request_id}&allocation_id=${d.id}`);
  async function proposal(d,patch={},expected=201){const latest=(await list(d)).quotes[0];return call('LOGISTICS','POST',`/requests/${d.delivery_request_id}/outsourcing-quotes`,{allocation_id:d.id,allocation_version:d.version,expected_quote_id:latest?.id??null,amount_rm:'123.45',quotation_reference:'SYNTHETIC-REF',valid_until:'2099-12-31',notes:'Synthetic quotation received by phone',...patch},expected);}
  async function decision(qid,decision='APPROVED',patch={},expected=200,role='MANAGEMENT'){const q=await get(qid);return call(role,'POST',`/outsourcing-quotes/${qid}/decision`,{decision,expected_revision:q.revision,remarks:decision==='REJECTED'?'Synthetic rejection reason':null,...patch},expected);}
  const book=(d,expected=201,role='LOGISTICS')=>call(role,'POST',`/requests/${d.delivery_request_id}/allocation/confirm`,{allocation_id:d.id,version:d.version},expected);
  const save=(d,details)=>call('LOGISTICS','PUT',`/requests/${d.delivery_request_id}/allocation`,{version:d.version,approval_instance_id:d.approval_instance_id,details,...(d.batch_id?{batch_id:d.batch_id}:{})});
  const schedules=async r=>Number((await db.query('SELECT count(*) n FROM delivery_schedules WHERE delivery_request_id=$1',[r.id])).rows[0].n);
  const samplePdf=label=>new Promise((resolve,reject)=>{const doc=new PDFDocument(),chunks=[];doc.on('data',chunk=>chunks.push(chunk));doc.on('error',reject);doc.on('end',()=>resolve(Buffer.concat(chunks)));doc.text(label);doc.end()});
  const pdf=await samplePdf('Synthetic supplier quotation for isolated integration testing');
  async function upload(qid,{bytes=pdf,name='报价.pdf',expected=201,quoteRevision,role='LOGISTICS'}={}){const q=await get(qid);const res=await fetch(`${root}/outsourcing-quotes/${qid}/files`,{method:'POST',headers:{...(role?{Authorization:`Bearer ${tokens[role]}`} : {}),'Content-Type':'application/octet-stream','X-File-Name':encodeURIComponent(name),'X-Quote-Revision':String(quoteRevision??q.revision)},body:bytes});const data=await res.json();assert.equal(res.status,expected,data.error??res.status);return data;}

  await t.test('only Logistics submits, only Management decides, Admin cannot approve or confirm outside Logistics',async()=>{
   const f=await fixture();for(const role of [null,'SALES','PROCUREMENT','PRODUCT','DRIVER'])await call(role,'GET','/outsourcing-quotes',undefined,role?403:401);
   for(const role of ['MANAGEMENT','ADMIN','SALES','PROCUREMENT','PRODUCT','DRIVER'])await call(role,'POST',`/requests/${f.r.id}/outsourcing-quotes`,{},403);
   const q=await proposal(f.d);for(const role of ['LOGISTICS','ADMIN','SALES','PROCUREMENT','PRODUCT','DRIVER'])await decision(q.id,'APPROVED',{},403,role);
   await db.query("UPDATE app_users SET role='MANAGEMENT' WHERE id=$1",[users.LOGISTICS]);await assert.rejects(decideQuote(db,{id:users.LOGISTICS,role:'MANAGEMENT'},q.id,{decision:'APPROVED',expected_revision:1}),e=>e.status===403);await db.query("UPDATE app_users SET role='LOGISTICS' WHERE id=$1",[users.LOGISTICS]);
   await decision(q.id);await book(f.d,403,'ADMIN');await book(f.d,403,'MANAGEMENT');assert.equal(await schedules(f.r),0);
   const notice=(await call('LOGISTICS','GET','/status-notifications')).find(n=>n.delivery_request_id===f.r.id);
   assert.equal(notice.event_type,'COST_APPROVED');assert.equal(notice.details.amount_rm,'123.45');
   assert.equal(notice.details.cost_kind,'outsourcing-quote');
   for(const role of ['SALES','MANAGEMENT','ADMIN'])assert.ok(!(await call(role,'GET','/status-notifications')).some(n=>n.delivery_request_id===f.r.id));
   await db.query("UPDATE app_users SET role='SALES' WHERE id=$1",[users.LOGISTICS]);
   assert.ok(!(await call('LOGISTICS','GET','/status-notifications')).some(n=>n.delivery_request_id===f.r.id));
   await db.query("UPDATE app_users SET role='LOGISTICS' WHERE id=$1",[users.LOGISTICS]);
   for(const role of ['LOGISTICS','MANAGEMENT','ADMIN'])assert.equal((await call(role,'GET',`/outsourcing-quotes/${q.id}`)).id,q.id);
  });
  await t.test('missing or pending quotation blocks reservation; approved optional-file quotation binds exactly one booking',async()=>{
   const f=await fixture();await book(f.d,409);const q=await proposal(f.d);assert.equal((await get(q.id)).status,'PENDING');await book(f.d,409);assert.equal(await schedules(f.r),0);assert.equal((await db.query('SELECT count(*) n FROM pod_links l JOIN delivery_schedules s ON s.id=l.schedule_id WHERE s.delivery_request_id=$1',[f.r.id])).rows[0].n,'0');
   await decision(q.id);const result=await book(f.d);assert.equal(result.schedule.outsourcing_quote_id,q.id);assert.equal(result.allocation.details.approved_quote.id,q.id);assert.equal(result.allocation.details.approved_quote.amount_rm,'123.45');const used=await get(q.id);assert.equal(used.status,'USED');assert.equal(used.used_schedule_id,result.schedule.id);assert.equal((await db.query('SELECT estimated_cost_rm FROM delivery_requests WHERE id=$1',[f.r.id])).rows[0].estimated_cost_rm,'300.00');await book(f.d,409);
  });
  await t.test('quotation approval never replaces required delivery approval and Normal/Project both require it',async()=>{
   const pending=await fixture({status:'PENDING'}),q=await proposal(pending.d);await decision(q.id);await book(pending.d,409);assert.equal((await get(q.id)).status,'APPROVED');assert.equal(await schedules(pending.r),0);
   for(const type of ['NORMAL','PROJECT']){const f=await fixture({type});await book(f.d,409);const q=await proposal(f.d);await decision(q.id);await book(f.d);}
  });
  await t.test('rejection needs a reason; new proposal preserves old decisions and prevents stale concurrent replacement',async()=>{
   const f=await fixture(),first=await proposal(f.d);await decision(first.id,'REJECTED',{remarks:''},400);await decision(first.id,'REJECTED');await book(f.d,409);
   const next=await proposal(f.d,{amount_rm:'124.00'});assert.equal((await get(next.id)).previous_quote_id,first.id);assert.equal((await get(first.id)).status,'REJECTED');await decision(next.id);const replacement=await proposal(f.d,{amount_rm:'125.00'});assert.equal((await get(next.id)).status,'SUPERSEDED');assert.ok((await get(next.id)).decider_name);await book(f.d,409);
   await proposal(f.d,{expected_quote_id:next.id},409);await decision(replacement.id);await assert.rejects(db.query('UPDATE outsourcing_quotations SET amount_rm=999,revision=revision+1 WHERE id=$1',[replacement.id]),/immutable/);await assert.rejects(db.query('DELETE FROM outsourcing_quotations WHERE id=$1',[first.id]),/cannot be deleted/);
  });
  await t.test('unchanged plan and administrative readiness updates preserve approval; commercial changes supersede it',async()=>{
   const f=await fixture(),q=await proposal(f.d);await decision(q.id);let d=await save(f.d,{...f.d.details,scheduled_start:'2039-05-01T02:00:00Z'});assert.equal((await get(q.id)).usable,true);
   d=await save(d,{...d.details,provider_confirmed:false,permit_status:'PENDING',tracking_number:'TRACK-ADDED'});assert.equal((await get(q.id)).usable,true);await book(d,422);
   d=await save(d,{...d.details,provider_confirmed:true,permit_status:'APPROVED'});assert.equal((await get(q.id)).usable,true);
   d=await save(d,{...d.details,equipment_notes:'Additional tail lift',manpower_count:3});assert.equal((await get(q.id)).status,'SUPERSEDED');await book(d,409);
   d=await save(d,{...d.details,equipment_notes:null,manpower_count:null});assert.equal((await get(q.id)).status,'SUPERSEDED');await book(d,409);
   const fresh=await proposal(d);await decision(fresh.id);await book(d);
  });
  await t.test('provider, request scope and approval-cycle changes cannot use an older Management approval',async()=>{
   const other=(await db.query("SELECT code FROM transport_services WHERE is_active AND code NOT IN ('OWN','LOCAL_LINECLEAR') ORDER BY code LIMIT 1")).rows[0].code;
   const f=await fixture(),q=await proposal(f.d);await decision(q.id);const d=await save(f.d,{...f.d.details,provider_code:other});assert.equal((await get(q.id)).usable,false);await book(d,409);
   const changed=await fixture(),old=await proposal(changed.d);await decision(old.id);await db.query("UPDATE delivery_requests SET delivery_address='Changed commercial destination' WHERE id=$1",[changed.r.id]);assert.equal((await get(old.id)).usable,false);await book(changed.d,409);
   const cycle=await fixture(),quote=await proposal(cycle.d);await decision(quote.id);await db.query('UPDATE delivery_approval_instances SET superseded_at=clock_timestamp() WHERE id=$1',[cycle.approval]);await book(cycle.d,409);assert.equal((await get(quote.id)).usable,false);
  });
  await t.test('expired quotations cannot be created, approved or used for a new booking',async()=>{
   const f=await fixture();await proposal(f.d,{valid_until:'2000-01-01'},422);await proposal(f.d,{valid_until:'2039-02-30'},400);const q=await proposal(f.d);await decision(q.id);
   await db.query("UPDATE outsourcing_quotations SET status='SUPERSEDED',revision=revision+1 WHERE id=$1",[q.id]);
   const expired=(await db.query(`INSERT INTO outsourcing_quotations(allocation_id,delivery_request_id,batch_id,approval_instance_id,provider_code,amount_rm,valid_until,scope_snapshot,scope_fingerprint,created_by,status,decided_by,decided_at)
     SELECT allocation_id,delivery_request_id,batch_id,approval_instance_id,provider_code,amount_rm,'2000-01-01',scope_snapshot,scope_fingerprint,created_by,'APPROVED',$2,clock_timestamp() FROM outsourcing_quotations WHERE id=$1 RETURNING id`,[q.id,users.MANAGEMENT])).rows[0];
   assert.equal((await get(expired.id)).expired,true);await book(f.d,409);assert.equal(await schedules(f.r),0);
   await db.query("UPDATE outsourcing_quotations SET status='SUPERSEDED',revision=revision+1 WHERE id=$1",[expired.id]);const pending=(await db.query(`INSERT INTO outsourcing_quotations(allocation_id,delivery_request_id,batch_id,approval_instance_id,provider_code,amount_rm,valid_until,scope_snapshot,scope_fingerprint,created_by)
     SELECT allocation_id,delivery_request_id,batch_id,approval_instance_id,provider_code,amount_rm,'2000-01-01',scope_snapshot,scope_fingerprint,created_by FROM outsourcing_quotations WHERE id=$1 RETURNING id`,[q.id])).rows[0];await decision(pending.id,'APPROVED',{},409);
  });
  await t.test('approved quote cannot cross a request/DO; a failed attempt retry needs a new approved proposal',async()=>{
   const f=await fixture({batches:true,type:'NORMAL'}),first=await proposal(f.plans[0]);await decision(first.id);await book(f.plans[1],409);await call('LOGISTICS','POST',`/requests/${f.r.id}/allocation/confirm`,{allocation_id:f.plans[1].id,version:f.plans[1].version,quotation_id:first.id},400);
   const booked=await book(f.plans[0]);assert.equal(booked.schedule.batch_id,f.plans[0].batch_id);await db.query("UPDATE delivery_schedules SET status='CANCELLED' WHERE id=$1",[booked.schedule.id]);
   const retry=await call('LOGISTICS','PUT',`/requests/${f.r.id}/allocation`,{version:0,approval_instance_id:f.approval,batch_id:f.plans[0].batch_id,details:f.plans[0].details});await book(retry,409);const fresh=await proposal(retry);await decision(fresh.id);const result=await book(retry);assert.notEqual(result.schedule.outsourcing_quote_id,first.id);assert.equal((await get(first.id)).used_schedule_id,booked.schedule.id);
   const second=await proposal(f.plans[1]);await decision(second.id);assert.equal((await book(f.plans[1])).schedule.outsourcing_quote_id,second.id);
  });
  await t.test('attachments use private PDF/photo storage, shared revisions and immutable decided evidence',async()=>{
   const f=await fixture(),q=await proposal(f.d);const original=await get(q.id);await upload(q.id,{bytes:Buffer.from('not a file'),expected:415});await upload(q.id,{bytes:Buffer.from('%PDF-1.7 missing EOF'),expected:415});await upload(q.id,{bytes:Buffer.from('000000206674797069736f6d00000200','hex'),expected:415});await upload(q.id,{name:'../escape.pdf',expected:400});
   const huge=Buffer.alloc(10*1024*1024+1);pdf.copy(huge);await upload(q.id,{bytes:huge,expected:413});for(const role of ['SALES','MANAGEMENT','ADMIN','DRIVER'])await upload(q.id,{role,expected:403});
   const file=await upload(q.id);await decision(q.id,'APPROVED',{expected_revision:original.revision},409);await upload(q.id,{expected:409});let detail=await get(q.id);assert.equal(detail.files.length,1);assert.equal(detail.files[0].original_filename,'报价.pdf');assert.ok(!JSON.stringify(detail).includes('storage_ref'));assert.ok(!JSON.stringify(detail).includes('sha256'));
   const other=await proposal((await fixture()).d);await call('LOGISTICS','GET',`/outsourcing-quotes/${other.id}/files/${file.id}`,undefined,404);await call('SALES','GET',`/outsourcing-quotes/${q.id}/files/${file.id}`,undefined,403);
   const response=await fetch(`${root}/outsourcing-quotes/${q.id}/files/${file.id}`,{headers:{Authorization:`Bearer ${tokens.MANAGEMENT}`}});assert.equal(response.headers.get('content-type'),'application/pdf');assert.match(response.headers.get('content-disposition'),/attachment/);assert.deepEqual(Buffer.from(await response.arrayBuffer()),pdf);
   await call('LOGISTICS','DELETE',`/outsourcing-quotes/${q.id}/files/${file.id}`,{expected_revision:detail.revision});assert.equal((await get(q.id)).files.length,0);const kept=await upload(q.id,{bytes:png,name:'quotation.png'});await decision(q.id);await upload(q.id,{bytes:pdf,expected:409});await call('LOGISTICS','DELETE',`/outsourcing-quotes/${q.id}/files/${kept.id}`,{expected_revision:(await get(q.id)).revision},409);await assert.rejects(db.query('DELETE FROM outsourcing_quotation_files WHERE id=$1',[kept.id]),/immutable/);await book(f.d);
  });
  await t.test('concurrent new proposals, Management decisions and bookings never double-approve or double-reserve',async()=>{
   const f=await fixture(),body={allocation_id:f.d.id,allocation_version:f.d.version,expected_quote_id:null,amount_rm:'10.00',valid_until:'2099-12-31'};
   const results=await Promise.all([send('LOGISTICS','POST',`/requests/${f.r.id}/outsourcing-quotes`,body),send('LOGISTICS','POST',`/requests/${f.r.id}/outsourcing-quotes`,body)]);assert.deepEqual(results.map(r=>r.status).sort(),[201,409]);const q=(await list(f.d)).quotes[0];const decisions=await Promise.all(['APPROVED','REJECTED'].map(decision=>send('MANAGEMENT','POST',`/outsourcing-quotes/${q.id}/decision`,{decision,expected_revision:q.revision,remarks:'Synthetic concurrent review'})));assert.deepEqual(decisions.map(r=>r.status).sort(),[200,409]);
   let approved=await get(q.id);if(approved.status==='REJECTED'){const next=await proposal(f.d);await decision(next.id);approved=await get(next.id)}
   const bookings=await Promise.all([0,1].map(()=>send('LOGISTICS','POST',`/requests/${f.r.id}/allocation/confirm`,{allocation_id:f.d.id,version:f.d.version})));assert.deepEqual(bookings.map(r=>r.status).sort(),[201,409]);assert.equal(await schedules(f.r),1);assert.equal((await get(approved.id)).status,'USED');
  });

  await t.test('attachment edits racing a decision require a fresh review, and the five-file limit is enforced',async()=>{
   const f=await fixture(),q=await proposal(f.d),opened=await get(q.id);
   const attach=fetch(`${root}/outsourcing-quotes/${q.id}/files`,{method:'POST',headers:{Authorization:`Bearer ${tokens.LOGISTICS}`,'Content-Type':'application/octet-stream','X-File-Name':'race.pdf','X-Quote-Revision':String(opened.revision)},body:pdf});
   const approve=send('MANAGEMENT','POST',`/outsourcing-quotes/${q.id}/decision`,{decision:'APPROVED',expected_revision:opened.revision});
   const results=await Promise.all([attach,approve]);assert.equal(results.filter(r=>r.ok).length,1);assert.ok(results.every(r=>[200,201,409].includes(r.status)));const after=await get(q.id);assert.equal(after.status==='APPROVED',results[1].ok);
   const limited=await proposal((await fixture()).d);for(let i=0;i<5;i++)await upload(limited.id,{bytes:await samplePdf('Synthetic quotation page '+i),name:`file-${i}.pdf`});await upload(limited.id,{bytes:png,name:'extra.png',expected:409});assert.equal((await get(limited.id)).files.length,5);
  });
  await t.test('quotation file audit failures preserve metadata and stored evidence on rollback',async()=>{
   const f=await fixture(),q=await proposal(f.d);await db.query("CREATE FUNCTION reject_quotation_file_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.entity_type='quotation_file' THEN RAISE EXCEPTION 'synthetic failure'; END IF; RETURN NEW; END $$");await db.query('CREATE TRIGGER reject_quotation_file_audit BEFORE INSERT ON configuration_audit_records FOR EACH ROW EXECUTE FUNCTION reject_quotation_file_audit()');
   await upload(q.id,{expected:500});assert.equal((await get(q.id)).files.length,0);assert.equal((await get(q.id)).revision,1);await db.query('DROP TRIGGER reject_quotation_file_audit ON configuration_audit_records');const file=await upload(q.id);
   await db.query('CREATE TRIGGER reject_quotation_file_audit BEFORE INSERT ON configuration_audit_records FOR EACH ROW EXECUTE FUNCTION reject_quotation_file_audit()');const before=await get(q.id);await call('LOGISTICS','DELETE',`/outsourcing-quotes/${q.id}/files/${file.id}`,{expected_revision:before.revision},500);const after=await get(q.id);assert.equal(after.files.length,1);assert.equal(after.revision,before.revision);const response=await fetch(`${root}/outsourcing-quotes/${q.id}/files/${file.id}`,{headers:{Authorization:`Bearer ${tokens.LOGISTICS}`}});assert.equal(response.status,200);assert.deepEqual(Buffer.from(await response.arrayBuffer()),pdf);await db.query('DROP TRIGGER reject_quotation_file_audit ON configuration_audit_records');
  });

  await t.test('switching the saved allocation to an internal shared trip supersedes its external quotation',async()=>{
   const f=await fixture({type:'NORMAL'});await db.query("UPDATE delivery_requests SET delivery_zone='Local' WHERE id=$1",[f.r.id]);const q=await proposal(f.d);await decision(q.id);
   const vehicle=(await db.query("INSERT INTO vehicles(plate_number,vehicle_type,max_load_kg,capacity_confirmed) VALUES('QUOTE-TO-INTERNAL','VAN',1000,TRUE) RETURNING id")).rows[0].id;
   await db.query("INSERT INTO driver_contacts(driver_id,phone_e164,updated_by) VALUES($1,'+60155555555',$2)",[users.DRIVER,users.LOGISTICS]);
   const trip=await call('LOGISTICS','POST','/trips',{vehicle_id:vehicle,driver_id:users.DRIVER,delivery_zone:'Local',date:'2039-05-01',run:'MORNING',scheduled_end:'2039-05-01T12:00:00+08:00',max_stops:3},201);
   const result=await call('LOGISTICS','POST',`/requests/${f.r.id}/trip-allocation`,{trip_id:trip.id},201);assert.equal(result.schedule.transport_mode,'INTERNAL');assert.equal(result.schedule.outsourcing_quote_id,null);assert.equal((await get(q.id)).status,'SUPERSEDED');
  });
  await t.test('quote/audit/booking failures roll back decisions, consumed approvals and reservations',async()=>{
   const f=await fixture(),q=await proposal(f.d);await db.query("CREATE FUNCTION reject_quote_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.entity_type='outsourcing_quote' THEN RAISE EXCEPTION 'synthetic failure'; END IF; RETURN NEW; END $$");await db.query('CREATE TRIGGER reject_quote_audit BEFORE INSERT ON configuration_audit_records FOR EACH ROW EXECUTE FUNCTION reject_quote_audit()');await decision(q.id,'APPROVED',{},500);assert.equal((await get(q.id)).status,'PENDING');await db.query('DROP TRIGGER reject_quote_audit ON configuration_audit_records');await decision(q.id);
   await db.query('CREATE TRIGGER reject_quote_audit BEFORE INSERT ON configuration_audit_records FOR EACH ROW EXECUTE FUNCTION reject_quote_audit()');await book(f.d,500);assert.equal(await schedules(f.r),0);assert.equal((await get(q.id)).status,'APPROVED');assert.equal((await get(q.id)).used_schedule_id,null);await db.query('DROP TRIGGER reject_quote_audit ON configuration_audit_records');await book(f.d);
  });
  await t.test('invalid amounts, unknown/forged properties and stale versions fail without changing approval authority',async()=>{
   const f=await fixture();for(const amount_rm of [-1,123,'-1','1.001','1e3','10000000000',''])await proposal(f.d,{amount_rm},400);await proposal(f.d,{status:'APPROVED'},400);await proposal(f.d,{provider_code:'OWN'},400);await proposal(f.d,{allocation_version:f.d.version+1},409);
   const q=await proposal(f.d);await decision(q.id,'APPROVED',{force:true},400);await decision(q.id,'APPROVED',{expected_revision:0},400);await db.query('UPDATE app_users SET is_active=FALSE WHERE id=$1',[users.MANAGEMENT]);await decision(q.id,'APPROVED',{},401);await db.query('UPDATE app_users SET is_active=TRUE WHERE id=$1',[users.MANAGEMENT]);
   const queue=await call('MANAGEMENT','GET','/outsourcing-quotes?limit=2');assert.ok(queue.quotes.length<=2);if(queue.next_after){const next=await call('MANAGEMENT','GET',`/outsourcing-quotes?limit=2&after=${queue.next_after}`);assert.ok(!next.quotes.some(q=>queue.quotes.some(p=>p.id===q.id)))}
  });
 }finally{if(server){server.closeAllConnections?.();await new Promise(r=>server.close(r));}if(db)await db.end();await pool.end();}
});
