import {requestFixture} from './helpers/projectFixture.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import pg from 'pg';
import pool from '../src/config/db.js';
import {createApp} from '../server.js';
import {hashToken} from '../src/auth.js';
import {reviewPriority} from '../src/services/priorityReview.js';

test('Logistics and Management own priority and urgency without bypassing policies, approvals or history',{timeout:90000},async t=>{
 const schema=`df_priority_${Date.now()}_${randomBytes(3).toString('hex')}`;let db,server;
 try {
  await pool.query(`CREATE SCHEMA ${schema}`);console.log(`Priority test schema retained: ${schema}`);
  db=new pg.Pool({...pool.options,password:pool.options.password,options:`-c search_path=${schema}`,max:10});
  const dir=new URL('../../database/migrations/',import.meta.url);
  for(const f of (await readdir(dir)).filter(f=>/^\d{3}_.+\.sql$/.test(f)).sort())await db.query(await readFile(new URL(f,dir),'utf8'));
  await db.query(await readFile(new URL('../../database/seeds/001_demo_approval_workflows.sql',import.meta.url),'utf8'));
  // Legacy-flow regression fixtures: new-request requirements have their own batch suite.
  await db.query('ALTER TABLE delivery_requests ALTER COLUMN requires_batch_plan SET DEFAULT FALSE');
  const users={},tokens={};
  for(const role of ['SALES','PROCUREMENT','PRODUCT','LOGISTICS','MANAGEMENT','ADMIN','DRIVER']){
   users[role]=(await db.query('INSERT INTO app_users(full_name,email,role) VALUES($1,$2,$3) RETURNING id',[role,`${role}@priority.test.invalid`,role])).rows[0].id;
   tokens[role]=randomBytes(32).toString('hex');await db.query("INSERT INTO api_access_tokens(user_id,token_hash,expires_at) VALUES($1,$2,NOW()+INTERVAL '1 hour')",[users[role],hashToken(tokens[role])]);
  }
  await db.query("INSERT INTO delivery_pricing(delivery_type,base_cost_rm,per_kg_rm,updated_by) VALUES('PROJECT',300,0,$1)",[users.MANAGEMENT]);
  server=createApp(db).listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const root=`http://127.0.0.1:${server.address().port}`;
  async function call(role,method,path,body,expected=200){const r=await fetch(root+'/api'+path,{method,headers:{...(role?{Authorization:`Bearer ${tokens[role]}`} : {}),'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)}),data=await r.json();assert.equal(r.status,expected,`${method} ${path}: ${data.error ?? r.status}`);return data;}
  const input=requestFixture({so_number:'SO-PRIORITY-UAT',customer_contact_phone:'+60000000000',customer_name:'Synthetic priority UAT',delivery_address:'Synthetic destination',delivery_type:'PROJECT',requested_date:'2026-11-22',shipment_weight_kg:10});
  const create=async(patch={},role='SALES')=>(await call(role,'POST','/requests',requestFixture({...input,...patch}),201)).request;
  const get=r=>call('LOGISTICS','GET',`/requests/${r.id}`);
  const review=async(r,patch={},expected=200)=>call('LOGISTICS','PUT',`/requests/${r.id}/priority`,{priority:'NORMAL',urgency:'NORMAL',approval_instance_id:(await get(r)).approval_instance.id,reason:'Logistics UAT review',...patch},expected);
  let request,original,current;
  await t.test('requesters cannot forge either field or review metadata in submission or corrections',async()=>{
   for(const role of ['SALES','PROCUREMENT','PRODUCT']){
    for(const patch of [{priority:'HIGH'},{urgency:'URGENT'},{priority_review_required:false},{priority_reviewed_by:users.LOGISTICS}])await call(role,'POST','/requests',{...input,...patch},400);
    const r=await create({},role);assert.equal(r.priority,'NORMAL');assert.equal(r.urgency,'NORMAL');assert.equal(r.priority_review_required,true);
    await call(role,'POST',`/requests/${r.id}/correct`,{approval_instance_id:(await get(r)).approval_instance.id,reason:'Forged priority',request:{...input,priority:'HIGH'}},400);
   }
   request=await create();original=await get(request);
  });
  await t.test('Logistics and Management may review; validation, pending approvals and version checks enforced server-side',async()=>{
   const body={priority:'NORMAL',urgency:'NORMAL',approval_instance_id:original.approval_instance.id,reason:'Review'};
   for(const role of [null,'SALES','PROCUREMENT','PRODUCT','ADMIN','DRIVER'])await call(role,'PUT',`/requests/${request.id}/priority`,body,role?403:401);
   await assert.rejects(reviewPriority(db,{id:users.ADMIN,role:'ADMIN'},request.id,body),/Only Logistics/);
   for(const patch of [{priority:'SUPER'},{urgency:'HIGH'},{reason:''},{status:'APPROVED'}])await review(request,patch,400);
   await review(request,{approval_instance_id:'999999'},409);
   await call('LOGISTICS','POST',`/requests/${request.id}/approvals/${original.steps[0].id}`,{decision:'APPROVED'},422);
   const saved=await review(request);current=await get(request);
   assert.equal(saved.request.priority_reviewed_by,users.LOGISTICS);assert.equal(saved.request.priority_review_required,false);assert.ok(saved.request.priority_reviewed_at);
   assert.equal(current.request.estimated_cost_rm,original.request.estimated_cost_rm);assert.notEqual(current.approval_instance.id,original.approval_instance.id);
   assert.deepEqual((await db.query('SELECT * FROM delivery_approval_instance_steps WHERE approval_instance_id=$1 ORDER BY step_order,id',[original.approval_instance.id])).rows,original.steps);
   assert.ok(current.changes.some(c=>c.entity_type==='request_priority' && c.actor_id===users.LOGISTICS));
  });
  await t.test('policy failure rolls back values and snapshots; reviewed values select their workflow using the original requester role',async()=>{
   const policy=await call('MANAGEMENT','POST','/config/policies',{rule_name:'Urgent contact required',priority:0,is_active:true,conditions:{all:[{field:'urgency',op:'eq',value:'URGENT'}]},actions:{type:'REQUIRE',fields:['customer_contact_phone'],message:'Phone required'}},201);
   // Simulate an existing pre-R015 record without inventing a contact number.
   await db.query('UPDATE delivery_requests SET customer_contact_phone=NULL WHERE id=$1',[request.id]);
   const before=await get(request);await review(request,{priority:'HIGH',urgency:'URGENT'},422);const after=await get(request);assert.equal(after.approval_instance.id,before.approval_instance.id);assert.equal(after.request.priority,'NORMAL');
   await call('MANAGEMENT','PUT',`/requests/${request.id}/priority`,{priority:'HIGH',urgency:'URGENT',approval_instance_id:before.approval_instance.id,reason:'Management urgent policy check'},422);
   const workflow=await call('MANAGEMENT','POST','/config/workflows',{name:'Urgent Sales review',priority:0,is_active:true,conditions:{all:[{field:'urgency',op:'eq',value:'URGENT'},{field:'requester_role',op:'eq',value:'SALES'}]},steps:[{step_order:1,approver_role:'LOGISTICS',is_required:true},{step_order:2,approver_role:'MANAGEMENT',is_required:true}]},201);
   const r=await create({customer_contact_phone:'+60123456789'}),old=await get(r);await review(r,{priority:'HIGH',urgency:'URGENT'});const v=await get(r);
   assert.equal(v.approval_instance.source_workflow_id,workflow.id);assert.equal(v.approval_instance.request_snapshot.requester_role,'SALES');assert.equal(v.approval_instance.request_snapshot.priority,'HIGH');assert.equal(old.approval_instance.request_snapshot.priority,'NORMAL');
   await call('MANAGEMENT','PUT',`/config/policies/${policy.id}`,{rule_name:'Urgent contact required',priority:0,is_active:false,conditions:{all:[{field:'urgency',op:'eq',value:'URGENT'}]},actions:{type:'REQUIRE',fields:['customer_contact_phone'],message:'Phone required'}},200);
  });
  await t.test('Management may set both fields, but must restart approvals and cannot bypass Logistics approval or scheduling locks',async()=>{
   const r=await create(),before=await get(r);
   const result=await call('MANAGEMENT','PUT',`/requests/${r.id}/priority`,{priority:'HIGH',urgency:'URGENT',approval_instance_id:before.approval_instance.id,reason:'Management confirmed timing'});
   assert.equal(result.request.priority,'HIGH');assert.equal(result.request.urgency,'URGENT');assert.equal(result.request.status,'PENDING');assert.equal(result.request.priority_reviewed_by,users.MANAGEMENT);
   let v=await get(r);assert.notEqual(v.approval_instance.id,before.approval_instance.id);assert.equal(v.approval_instance.request_snapshot.requester_role,'SALES');
   assert.ok(v.changes.some(c=>c.after_value.reviewer_role==='MANAGEMENT' && c.actor_id===users.MANAGEMENT));
   const management=v.steps.find(s=>s.approver_role==='MANAGEMENT');await call('MANAGEMENT','POST',`/requests/${r.id}/approvals/${management.id}`,{decision:'APPROVED'},409);
   await call('LOGISTICS','PUT',`/requests/${r.id}/packaging`,{packages:[{unit:'BX',quantity:1,gross_weight_kg:10}],expected_packages:[],approval_instance_id:v.approval_instance.id});
   await call('LOGISTICS','POST',`/requests/${r.id}/approvals/${v.steps.find(s=>s.approver_role==='LOGISTICS').id}`,{decision:'APPROVED'});
   v=await get(r);const priorId=v.approval_instance.id;
   await call('MANAGEMENT','PUT',`/requests/${r.id}/priority`,{priority:'LOW',urgency:'NORMAL',approval_instance_id:priorId,reason:'Management revised priority'});
   v=await get(r);assert.equal(v.request.priority,'LOW');assert.equal(v.request.urgency,'NORMAL');assert.equal(v.history.length,1);assert.equal(v.steps[0].status,'READY');assert.equal(v.request.packages.length,1);
   await db.query("INSERT INTO delivery_schedules(delivery_request_id,scheduled_start,scheduled_end,status) VALUES($1,'2026-11-22T09:00:00+08:00','2026-11-22T10:00:00+08:00','PLANNED')",[r.id]);
   await call('MANAGEMENT','PUT',`/requests/${r.id}/priority`,{priority:'HIGH',urgency:'URGENT',approval_instance_id:v.approval_instance.id,reason:'Cannot edit active booking'},409);
  });
  await t.test('re-review restarts approvals; corrections preserve values but require fresh review',async()=>{
   const r=await create();await review(r,{priority:'HIGH',urgency:'URGENT'});let v=await get(r);
   await call('LOGISTICS','PUT',`/requests/${r.id}/packaging`,{packages:[{unit:'BX',quantity:1,gross_weight_kg:10}],expected_packages:[],approval_instance_id:v.approval_instance.id});
   await call('LOGISTICS','POST',`/requests/${r.id}/approvals/${v.steps[0].id}`,{decision:'APPROVED'});
   const decided=await get(r);await review(r,{priority:'LOW',urgency:'NORMAL'});v=await get(r);assert.equal(v.history.length,1);assert.equal(v.steps[0].status,'READY');assert.equal(v.request.packages.length,1);
   assert.equal(v.previous_approvals.find(a=>a.id===decided.approval_instance.id).request_snapshot.priority,'HIGH');
   const corrected=await call('SALES','POST',`/requests/${r.id}/correct`,{request:{...input,delivery_address:'Corrected destination'},approval_instance_id:v.approval_instance.id,reason:'Address corrected'});
   assert.equal(corrected.request.priority,'LOW');assert.equal(corrected.request.urgency,'NORMAL');assert.equal(corrected.request.priority_review_required,true);assert.equal(corrected.request.priority_reviewed_by,null);
  });
  await t.test('concurrent reviews accept one; scheduled/completed requests and rejected requests remain protected',async()=>{
   const r=await create(),v=await get(r),body={priority:'NORMAL',urgency:'NORMAL',approval_instance_id:v.approval_instance.id,reason:'Concurrent review'};
   const responses=await Promise.all(['LOGISTICS','MANAGEMENT'].map(role=>fetch(root+`/api/requests/${r.id}/priority`,{method:'PUT',headers:{Authorization:`Bearer ${tokens[role]}`,'Content-Type':'application/json'},body:JSON.stringify(body)})));assert.deepEqual(responses.map(r=>r.status).sort(),[200,409]);
   await db.query("INSERT INTO delivery_schedules(delivery_request_id,scheduled_start,scheduled_end,status) VALUES($1,'2026-11-22T09:00:00+08:00','2026-11-22T10:00:00+08:00','PLANNED')",[r.id]);await review(r,{},409);
   await db.query("UPDATE delivery_schedules SET status='COMPLETED' WHERE delivery_request_id=$1",[r.id]);await review(r,{},409);
   const rejected=await create(),rv=await get(rejected);await call('LOGISTICS','POST',`/requests/${rejected.id}/approvals/${rv.steps[0].id}`,{decision:'REJECTED',remarks:'Missing details'});await review(rejected,{},409);
  });
  await t.test('audit failure rolls back the entire review and supersession',async()=>{
   const r=await create(),before=await get(r);
   await db.query(`CREATE FUNCTION fail_priority_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.entity_type='request_priority' AND NEW.entity_id='${Number(r.id)}' THEN RAISE EXCEPTION 'Synthetic audit failure'; END IF; RETURN NEW; END $$`);
   await db.query('CREATE TRIGGER fail_priority_review_audit BEFORE INSERT ON configuration_audit_records FOR EACH ROW EXECUTE FUNCTION fail_priority_audit()');
   await review(r,{priority:'HIGH'},500);const after=await get(r);assert.equal(after.approval_instance.id,before.approval_instance.id);assert.equal(after.request.priority,'NORMAL');assert.equal(after.request.priority_review_required,true);
  });
 } finally{if(server)await new Promise(r=>server.close(r));if(db)await db.end();await pool.end();}
});
