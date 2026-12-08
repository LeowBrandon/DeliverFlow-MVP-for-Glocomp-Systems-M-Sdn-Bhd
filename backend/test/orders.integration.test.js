import {requestFixture} from './helpers/projectFixture.js';
import {uploadPodPhoto} from './helpers/podEvidence.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {readdir,readFile} from 'node:fs/promises';
import pg from 'pg';
import pool from '../src/config/db.js';
import {createApp} from '../server.js';
import {hashToken} from '../src/auth.js';

test('order traceability: request, search, driver, immutable POD and completion notification',{timeout:90000},async t=>{
 const schema=`df_orders_${Date.now()}_${randomBytes(3).toString('hex')}`;let db,server;
 try {
  await pool.query(`CREATE SCHEMA ${schema}`);console.log(`Order test schema retained: ${schema}`);
  db=new pg.Pool({...pool.options,password:pool.options.password,options:`-c search_path=${schema}`,max:10});
  const dir=new URL('../../database/migrations/',import.meta.url);
  for(const file of (await readdir(dir)).filter(f=>/^\d{3}_.+\.sql$/.test(f)).sort())await db.query(await readFile(new URL(file,dir),'utf8'));
  await db.query(await readFile(new URL('../../database/seeds/001_demo_approval_workflows.sql',import.meta.url),'utf8'));
  // Legacy-flow regression fixtures: new-request requirements have their own batch suite.
  await db.query('ALTER TABLE delivery_requests ALTER COLUMN requires_batch_plan SET DEFAULT FALSE');
  // Existing scheduling regressions exercise pre-039 approval requirements.
  await db.query('ALTER TABLE delivery_requests ALTER COLUMN requires_project_cost_approval SET DEFAULT FALSE');
  const users={},tokens={};
  for(const role of ['SALES','PROCUREMENT','PRODUCT','LOGISTICS','MANAGEMENT','DRIVER']) {
   users[role]=(await db.query('INSERT INTO app_users(full_name,email,role) VALUES($1,$2,$3) RETURNING id',[role,`${role}@order.test.invalid`,role])).rows[0].id;
   tokens[role]=randomBytes(32).toString('hex');await db.query("INSERT INTO api_access_tokens(user_id,token_hash,expires_at) VALUES($1,$2,NOW()+INTERVAL '1 hour')",[users[role],hashToken(tokens[role])]);
  }
  const vehicle=(await db.query("INSERT INTO vehicles(plate_number,vehicle_type,max_load_kg) VALUES('ORDER-UAT','VAN',1000) RETURNING id")).rows[0].id;
  await db.query("INSERT INTO driver_contacts(driver_id,phone_e164,updated_by) VALUES($1,'+60123456789',$2)",[users.DRIVER,users.LOGISTICS]);
  await db.query("INSERT INTO delivery_pricing(delivery_type,base_cost_rm,per_kg_rm,updated_by) VALUES('PROJECT',300,0,$1)",[users.MANAGEMENT]);
  server=createApp(db).listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const root=`http://127.0.0.1:${server.address().port}`;
  async function call(role,method,path,body,expected=200){const r=await fetch(root+'/api'+path,{method,headers:{...(role?{Authorization:`Bearer ${tokens[role]}`} : {}),'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)}),data=await r.json();assert.equal(r.status,expected,`${method} ${path}: ${data.error ?? r.status}`);return data;}
  const input=requestFixture({so_number:' SO-TRACE-001 ',customer_contact_phone:'+60000000000',po_number:' PO-CLIENT-001 ',customer_name:'Order traceability UAT',delivery_address:'Synthetic destination',delivery_type:'PROJECT',requested_date:'2026-11-20',shipment_weight_kg:10});
  const create=async(patch={},role='SALES')=>(await call(role,'POST','/requests',requestFixture({...input,...patch}),201)).request;
  const get=async r=>call('LOGISTICS','GET',`/requests/${r.id}`);
  async function approve(r){let v=await get(r);if(v.request.priority_review_required){await call('LOGISTICS','PUT',`/requests/${r.id}/priority`,{priority:v.request.priority,urgency:v.request.urgency,approval_instance_id:v.approval_instance.id,reason:'Synthetic priority review'});v=await get(r)}await call('LOGISTICS','PUT',`/requests/${r.id}/packaging`,{packages:[{unit:'BX',quantity:1,gross_weight_kg:10}],expected_packages:[],approval_instance_id:v.approval_instance.id});for(let i=0;i<5;i++){v=await get(r);const step=v.steps.find(s=>s.status==='READY');if(!step){assert.equal(v.request.status,'APPROVED');return;}await call(step.approver_role,'POST',`/requests/${r.id}/approvals/${step.id}`,{decision:'APPROVED'});}}
  async function book(r,start='09',end='10'){await approve(r);const s=await call('LOGISTICS','POST',`/requests/${r.id}/schedule`,{vehicle_id:vehicle,driver_id:users.DRIVER,scheduled_start:`2026-11-20T${start}:00:00+08:00`,scheduled_end:`2026-11-20T${end}:00:00+08:00`},201);const preview=await call('LOGISTICS','POST',`/schedules/${s.id}/notification-preview`,{replace_link:true},201);return {s,preview,secret:preview.url.split('/').at(-1)};}
  let first,second,attempt,done;
  await t.test('SO required server-side, PO optional, duplicates permitted and canonical values trimmed',async()=>{
   for(const so_number of [undefined,'','   ','x'.repeat(101),123])await call('SALES','POST','/requests',{...input,so_number},400);
   await call('SALES','POST','/requests',{...input,po_number:'x'.repeat(101)},400);
   await call('SALES','POST','/requests',{...input,order_snapshot:{so_number:'forged'}},400);
   first=await create();second=await create({po_number:''});assert.equal(first.so_number,'SO-TRACE-001');assert.equal(first.po_number,'PO-CLIENT-001');assert.equal(second.po_number,null);
   assert.equal((await get(first)).approval_instance.request_snapshot.so_number,'SO-TRACE-001');
  });
  await t.test('records and case-insensitive SO/PO search retain requester ownership',async()=>{
   for(const term of ['so-trace-001','PO-CLIENT-001',`DF-${String(first.id).padStart(4,'0')}`]) {
    const found=await call('SALES','GET',`/requests?q=${encodeURIComponent(term)}`);assert.ok(found.requests.some(r=>r.id===first.id));assert.equal(found.requests[0].so_number,'SO-TRACE-001');
   }
   await create({so_number:'SO-PRIVATE-OTHER'},'PROCUREMENT');
   assert.equal((await call('SALES','GET','/requests?q=SO-PRIVATE-OTHER')).requests.length,0);
   assert.equal((await call('PROCUREMENT','GET','/requests?q=SO-PRIVATE-OTHER')).requests.length,1);
  });
  await t.test('driver page, driver API and UAT message share the same SO/PO',async()=>{
   attempt=await book(first);
   assert.match(attempt.preview.message,/SO: SO-TRACE-001 \| PO: PO-CLIENT-001/);
   const view=await call(null,'GET',`/pod/${attempt.secret}`);assert.equal(view.delivery.so_number,first.so_number);assert.equal(view.delivery.po_number,first.po_number);
   const assigned=await call('DRIVER','GET','/driver/deliveries');assert.equal(assigned[0].so_number,first.so_number);
   const page=await fetch(root+`/pod/${attempt.secret}`);assert.equal(page.status,200);const html=await page.text();assert.match(html,/SO-TRACE-001/);assert.match(html,/PO-CLIENT-001/);
  });
  await t.test('POD snapshot and one in-app notification commit together; client cannot override order identifiers',async()=>{
   await call(null,'POST',`/pod/${attempt.secret}/submit`,{outcome:'COMPLETED',so_number:'FORGED'},400);
   await uploadPodPhoto(root,attempt.secret);
   done=await call(null,'POST',`/pod/${attempt.secret}/submit`,{outcome:'COMPLETED',recipient_name:'Test recipient'});
   assert.equal(done.order_snapshot.so_number,first.so_number);
   await call(null,'POST',`/pod/${attempt.secret}/submit`,{outcome:'COMPLETED'},404);
   const notices=await call('SALES','GET','/notifications');assert.equal(notices.length,1);assert.equal(notices[0].pod_submission_id,done.submission_id);assert.deepEqual(notices[0].order_snapshot,done.order_snapshot);
   assert.equal((await call('PROCUREMENT','GET','/notifications')).length,0);
   await call(null,'GET','/notifications',undefined,401);await call('DRIVER','GET','/notifications',undefined,403);
   const record=await call('SALES','GET',`/requests/${first.id}`);assert.equal(record.pods[0].id,done.submission_id);assert.deepEqual(record.pods[0].order_snapshot,done.order_snapshot);
  });
  await t.test('later request edits cannot rewrite completed POD or notification snapshots',async()=>{
   // Synthetic schema only: emulate a later administrative data correction.
   await db.query("UPDATE delivery_requests SET so_number='SO-LATER',po_number='PO-LATER' WHERE id=$1",[first.id]);
   const view=await get(first);assert.equal(view.pods[0].order_snapshot.so_number,'SO-TRACE-001');
   const notices=await call('SALES','GET','/notifications');assert.equal(notices[0].order_snapshot.po_number,'PO-CLIENT-001');
   await assert.rejects(db.query("UPDATE pod_submissions SET order_snapshot='{}' WHERE id=$1",[done.submission_id]),/immutable/);
   await assert.rejects(db.query("UPDATE completion_notifications SET order_snapshot='{}' WHERE pod_submission_id=$1",[done.submission_id]),/immutable/);
  });
  await t.test('order corrections retain before/after values and restart approval; legacy records remain unguessed',async()=>{
   const r=await create({so_number:'SO-BEFORE'}),v=await get(r);
   const corrected=await call('SALES','POST',`/requests/${r.id}/correct`,{request:{...input,so_number:'SO-AFTER',po_number:null},reason:'Wrong order selected',approval_instance_id:v.approval_instance.id});
   assert.equal(corrected.request.status,'PENDING');assert.equal(corrected.approval_instance.request_snapshot.so_number,'SO-AFTER');
   const audit=(await db.query("SELECT before_value,after_value FROM configuration_audit_records WHERE entity_type='request_correction' AND entity_id=$1",[r.id])).rows[0];
   assert.equal(audit.before_value.so_number,'SO-BEFORE');assert.equal(audit.after_value.so_number,'SO-AFTER');
   const legacy=(await db.query("INSERT INTO delivery_requests(requested_by,customer_name,delivery_address,delivery_type,requested_date) VALUES($1,'Legacy','Synthetic','PROJECT','2026-11-20') RETURNING *",[users.SALES])).rows[0];
   assert.equal((await get(legacy)).request.so_number,null);
  });
  await t.test('failure produces an attempt snapshot but no false completion notification',async()=>{
   const b=await book(second,'11','12'),reason=(await db.query("SELECT id FROM delivery_failure_reasons WHERE code='OTHER'")).rows[0];
   const failed=await call(null,'POST',`/pod/${b.secret}/submit`,{outcome:'CANCELLED',failure_reason_id:reason.id,notes:'Synthetic shop closed'});assert.equal(failed.order_snapshot.po_number,null);
   assert.equal((await call('SALES','GET','/notifications')).length,1);
  });
  await t.test('notification insertion failure rolls back completion, POD and link consumption',async()=>{
   const r=await create({so_number:'SO-ROLLBACK'}),b=await book(r,'13','14');
   await db.query(`CREATE FUNCTION fail_completion_notice() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.delivery_request_id=${Number(r.id)} THEN RAISE EXCEPTION 'Synthetic notification failure'; END IF; RETURN NEW; END $$`);
   await db.query('CREATE TRIGGER test_fail_notice BEFORE INSERT ON completion_notifications FOR EACH ROW EXECUTE FUNCTION fail_completion_notice()');
   await uploadPodPhoto(root,b.secret);
   await call(null,'POST',`/pod/${b.secret}/submit`,{outcome:'COMPLETED'},500);
   assert.equal((await get(r)).schedules[0].status,'PLANNED');assert.equal((await get(r)).pods.length,0);
   assert.equal((await fetch(root+`/pod/${b.secret}`)).status,200);
  });
 } finally {if(server)await new Promise(r=>server.close(r));if(db)await db.end();await pool.end();}
});
