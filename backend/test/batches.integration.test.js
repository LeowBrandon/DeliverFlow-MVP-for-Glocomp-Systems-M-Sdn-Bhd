import {approveQuotationFixture} from './helpers/quotationFixture.js';
import {uploadPodPhoto} from './helpers/podEvidence.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import pg from 'pg';
import pool from '../src/config/db.js';
import {createApp} from '../server.js';
import {hashToken} from '../src/auth.js';
import {managementReport} from '../src/services/managementReport.js';

test('new requests split by DO, conserve quantities, reserve partial load and complete only after every batch',{timeout:90000},async t=>{
 const schema=`df_batches_${Date.now()}_${randomBytes(3).toString('hex')}`;let db,server;
 try {
  await pool.query(`CREATE SCHEMA ${schema}`);console.log(`Batch test schema retained: ${schema}`);
  db=new pg.Pool({...pool.options,password:pool.options.password,options:`-c search_path=${schema}`,max:10});
  const dir=new URL('../../database/migrations/',import.meta.url);
  for(const f of (await readdir(dir)).filter(f=>/^\d{3}_.+\.sql$/.test(f)).sort())await db.query(await readFile(new URL(f,dir),'utf8'));
  await db.query(await readFile(new URL('../../database/seeds/001_demo_approval_workflows.sql',import.meta.url),'utf8'));
  const users={},tokens={};
  for(const role of ['SALES','PROCUREMENT','PRODUCT','LOGISTICS','MANAGEMENT','ADMIN','DRIVER']){
   users[role]=(await db.query('INSERT INTO app_users(full_name,email,role) VALUES($1,$2,$3) RETURNING id',[`Batch ${role}`,`${role}@batch.invalid`,role])).rows[0].id;
   tokens[role]=randomBytes(32).toString('hex');await db.query("INSERT INTO api_access_tokens(user_id,token_hash,expires_at) VALUES($1,$2,NOW()+INTERVAL '1 hour')",[users[role],hashToken(tokens[role])]);
  }
  await db.query("INSERT INTO driver_contacts(driver_id,phone_e164,updated_by) VALUES($1,'+60123456789',$2)",[users.DRIVER,users.LOGISTICS]);
  await db.query("INSERT INTO delivery_pricing(delivery_type,base_cost_rm,per_kg_rm,updated_by) VALUES('NORMAL',300,0,$1)",[users.MANAGEMENT]);
  const vehicle=(await db.query("INSERT INTO vehicles(plate_number,vehicle_type,max_load_kg) VALUES('BATCH-6KG','VAN',6) RETURNING id")).rows[0].id;
  server=createApp(db).listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const root=`http://127.0.0.1:${server.address().port}`;
  async function call(role,method,path,body,expected=200){const r=await fetch(root+'/api'+path,{method,headers:{...(role?{Authorization:`Bearer ${tokens[role]}`} : {}),'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)}),data=await r.json();assert.equal(r.status,expected,`${method} ${path}: ${data.error ?? r.status}`);return data;}
  const input={so_number:'SO-BATCH-001',customer_contact_phone:'+60000000000',po_numbers:['PO-BATCH-001','PO-BATCH-002'],customer_name:'Split delivery customer',delivery_address:'Test address, Kuala Lumpur',delivery_zone:'KV',delivery_type:'NORMAL',preferred_run:'MORNING',requested_date:'2026-11-22',shipment_weight_kg:10};
  const r=(await call('SALES','POST','/requests',input,201)).request;
  const view=()=>call('LOGISTICS','GET',`/requests/${r.id}`);
  async function approve(target=r){const current=()=>call('LOGISTICS','GET',`/requests/${target.id}`);let d=await current();await call('LOGISTICS','PUT',`/requests/${target.id}/priority`,{priority:'NORMAL',urgency:'NORMAL',approval_instance_id:d.approval_instance.id,reason:'Batch review'});d=await current();await call('LOGISTICS','PUT',`/requests/${target.id}/packaging`,{packages:[{unit:'BX',quantity:10,gross_weight_kg:1}],expected_packages:[],approval_instance_id:d.approval_instance.id});for(let i=0;i<10;i++){d=await current();const step=d.steps.find(s=>s.status==='READY');if(!step)return;await call(step.approver_role,'POST',`/requests/${target.id}/approvals/${step.id}`,{decision:'APPROVED'});}}
  const items=[{do_number:'DO-6BOX',weight_kg:6,requested_date:'2026-11-22',preferred_run:'MORNING',quantities:[6]},{do_number:'DO-4BOX',weight_kg:4,requested_date:'2026-11-24',preferred_run:'MORNING',quantities:[4]}];
  const plan=async(batches=items,role='LOGISTICS',expected=200)=>call(role,'PUT',`/requests/${r.id}/batches`,{batches,approval_instance_id:(await view()).approval_instance.id,reason:'Split six boxes and four boxes'},expected);
  let batches,first,second,firstSecret;
  await t.test('new requests require batch plans and only Logistics may define DO numbers',async()=>{
   assert.equal(r.requires_batch_plan,true);await plan(items,'LOGISTICS',409);await approve();
   for(const role of ['SALES','PROCUREMENT','PRODUCT','MANAGEMENT','ADMIN','DRIVER'])await plan(items,role,403);
   await call('LOGISTICS','POST',`/requests/${r.id}/schedule`,{vehicle_id:vehicle,driver_id:users.DRIVER,scheduled_start:'2026-11-22T10:00:00+08:00',scheduled_end:'2026-11-22T12:00:00+08:00'},422);
   await plan([{...items[0],do_number:''},items[1]],'LOGISTICS',400);
   await plan([{...items[0],quantities:[7]},items[1]],'LOGISTICS',422);
   await plan([{...items[0],weight_kg:5},items[1]],'LOGISTICS',422);
   await plan([{...items[0]}, {...items[1],do_number:items[0].do_number}],'LOGISTICS',422);
   assert.equal((await db.query('SELECT count(*) FROM delivery_batches')).rows[0].count,'0');
   batches=(await plan()).batches;assert.equal(batches.length,2);assert.equal((await view()).request.status,'APPROVED');
   await plan(items,'LOGISTICS',409); // stale replacement must not overwrite the plan
  });
  await t.test('Dashboard and search expose customer, destination, SO/PO and every DO without leaking ownership',async()=>{
   const rows=(await call('SALES','GET','/requests?q=do-4box')).requests;assert.equal(rows.length,1);assert.equal(rows[0].delivery_address,input.delivery_address);assert.equal(rows[0].batches.length,2);assert.equal(rows[0].so_number,input.so_number);assert.equal(rows[0].batches[1].do_number,'DO-4BOX');
   assert.equal((await call('PRODUCT','GET','/requests?q=DO-4BOX')).requests.length,0);
   assert.ok((await call('SALES','GET','/request-updates')).some(n=>n.changes.some(c=>c.field==='delivery_batches')));
  });
  await t.test('unused plan can be cancelled and recreated; notification failure rolls back replacement',async()=>{
   await call('LOGISTICS','DELETE',`/requests/${r.id}/batches`,{reason:'Fix an unused plan'});
   assert.equal((await view()).batches.length,0);
   batches=(await plan()).batches;
   const before=batches.map(b=>b.id);
   await db.query("CREATE FUNCTION reject_batch_notice() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Injected notice failure'; END $$; CREATE TRIGGER reject_batch_notice BEFORE INSERT ON request_amendment_notifications FOR EACH ROW EXECUTE FUNCTION reject_batch_notice()");
   await call('LOGISTICS','PUT',`/requests/${r.id}/batches`,{approval_instance_id:(await view()).approval_instance.id,expected_batch_ids:before,reason:'Must roll back',batches:[{...items[0],do_number:'CHANGED-DO'},items[1]]},500);
   assert.deepEqual((await view()).batches.map(b=>b.id),before);
   await db.query('DROP TRIGGER reject_batch_notice ON request_amendment_notifications');
  });
  await t.test('first batch reserves only six kg; duplicate concurrent confirmation is rejected',async()=>{
   const details={transport_mode:'INTERNAL',vehicle_id:vehicle,driver_id:users.DRIVER,scheduled_start:'2026-11-22T10:00:00+08:00',work_end:'2026-11-22T12:00:00+08:00',confirmed_arrival:'2026-11-22T11:00:00+08:00'};
   const draft=await call('LOGISTICS','PUT',`/requests/${r.id}/allocation`,{batch_id:batches[0].id,version:0,approval_instance_id:(await view()).approval_instance.id,details});
   const send=()=>fetch(root+`/api/requests/${r.id}/allocation/confirm`,{method:'POST',headers:{Authorization:`Bearer ${tokens.LOGISTICS}`,'Content-Type':'application/json'},body:JSON.stringify({allocation_id:draft.id,version:draft.version})});
   const results=await Promise.all([send(),send()]);assert.deepEqual(results.map(r=>r.status).sort(),[201,409]);
   first=await results.find(r=>r.status===201).json();firstSecret=first.notification.url.split('/').at(-1);assert.equal(first.schedule.batch_id,batches[0].id);assert.match(first.notification.message,/DO-6BOX/);
   const html=await (await fetch(root+'/pod/'+firstSecret)).text();assert.match(html,/DO-6BOX/);assert.match(html,/6 × BX/);
   const d=await call(null,'GET','/pod/'+firstSecret);assert.equal(d.delivery.shipment_weight_kg,'6.00');assert.equal(d.delivery.packages[0].quantity,6);
  });
  await t.test('first POD records its DO and packages but the whole request remains partially complete',async()=>{
   await uploadPodPhoto(root,firstSecret);
   const done=await call(null,'POST',`/pod/${firstSecret}/submit`,{outcome:'COMPLETED',recipient_name:'First batch receiver'});assert.equal(done.order_snapshot.do_number,'DO-6BOX');assert.equal(done.order_snapshot.packages[0].quantity,6);
   assert.deepEqual(done.order_snapshot.po_numbers,input.po_numbers);
   assert.equal((await view()).fulfilment_status,'PARTIALLY_COMPLETED');
   const n=(await call('SALES','GET','/notifications')).at(-1);assert.equal(n.order_snapshot.fulfilment_status,'PARTIALLY_COMPLETED');
   const report=await managementReport(db,{from:'2026-11-22',to:'2026-11-24'});assert.equal(report.metrics.find(m=>m.id==='completed_requests').value,0);
   await assert.rejects(db.query("UPDATE delivery_batches SET do_number='REWRITE' WHERE id=$1",[batches[0].id]),/immutable/);
   await call('LOGISTICS','DELETE',`/requests/${r.id}/batches`,{reason:'Cannot remove history'},409);
   await call('LOGISTICS','PUT',`/requests/${r.id}/priority`,{priority:'HIGH',urgency:'URGENT',reason:'Cannot reset delivery',approval_instance_id:(await view()).approval_instance.id},409);
  });
  await t.test('second batch can use a later shared departure, consuming four kg and one stop',async()=>{
   const trip=await call('LOGISTICS','POST','/trips',{vehicle_id:vehicle,driver_id:users.DRIVER,delivery_zone:'KV',date:'2026-11-24',run:'MORNING',scheduled_end:'2026-11-24T12:00:00+08:00',max_stops:3},201);
   second=await call('LOGISTICS','POST',`/requests/${r.id}/trip-allocation`,{trip_id:trip.id,batch_id:batches[1].id},201);
   const available=await call('SALES','GET','/availability?date=2026-11-24&zone=KV');const slot=available.runs[0].trips.find(t=>t.id===trip.id);assert.equal(slot.remaining_kg,2);assert.equal(slot.remaining_stops,2);
   const secret=second.notification.url.split('/').at(-1),reason=(await db.query('SELECT id FROM delivery_failure_reasons WHERE is_active=TRUE ORDER BY id LIMIT 1')).rows[0];
   await call(null,'POST',`/pod/${secret}/submit`,{outcome:'CANCELLED',failure_reason_id:reason.id,notes:'Synthetic failed delivery'});
   assert.equal((await view()).batches[1].delivery_status,'NEEDS_RETRY');assert.equal((await call('SALES','GET','/notifications')).length,1);
  });
  await t.test('failed batch retries on another day using the same DO, including outsourced transport',async()=>{
   const provider=(await db.query("SELECT code FROM transport_services WHERE code<>'OWN' AND is_active=TRUE LIMIT 1")).rows[0];
   const details={transport_mode:'OUTSOURCED',external_kind:'DRIVER',provider_code:provider.code,provider_confirmed:true,outsourcing_reason_category:'VEHICLE_UNAVAILABLE',outsourcing_reason:'Own vehicle unavailable',external_driver_name:'External batch driver',external_driver_phone:'+60198765432',scheduled_start:'2026-11-25T15:00:00+08:00',work_end:'2026-11-25T17:00:00+08:00',confirmed_arrival:'2026-11-25T16:00:00+08:00'};
   const draft=await call('LOGISTICS','PUT',`/requests/${r.id}/allocation`,{batch_id:batches[1].id,version:0,approval_instance_id:(await view()).approval_instance.id,details});
   await approveQuotationFixture(db,root,tokens,r.id,draft);
   const retry=await call('LOGISTICS','POST',`/requests/${r.id}/allocation/confirm`,{allocation_id:draft.id,version:draft.version},201);
   assert.notEqual(retry.schedule.id,second.schedule.id);assert.equal(retry.schedule.batch_id,batches[1].id);
   const secret=retry.notification.url.split('/').at(-1);assert.equal((await call(null,'GET','/pod/'+secret)).delivery.do_number,'DO-4BOX');
   await uploadPodPhoto(root,secret);
   await call(null,'POST',`/pod/${secret}/submit`,{outcome:'COMPLETED'});
   const d=await view();assert.equal(d.fulfilment_status,'COMPLETED');assert.equal(d.schedules.length,3);assert.equal(d.batches.length,2);
   assert.equal((await call('SALES','GET','/notifications')).at(-1).order_snapshot.fulfilment_status,'COMPLETED');
   assert.deepEqual((await call('SALES','GET','/notifications')).at(-1).order_snapshot.po_numbers,input.po_numbers);
   const report=await managementReport(db,{from:'2026-11-22',to:'2026-11-24'});assert.equal(report.metrics.find(m=>m.id==='completed_requests').value,1);
   await call('LOGISTICS','POST',`/requests/${r.id}/trip-allocation`,{trip_id:'1',batch_id:batches[1].id},409);
  });
  await t.test('separate batches may overlap on different resources, while conflicting resources and foreign batches are rejected',async()=>{
   const other=(await call('SALES','POST','/requests',{...input,requested_date:'2026-11-28'},201)).request;
   await approve(other);
   const v=await call('LOGISTICS','GET',`/requests/${other.id}`);
   const plan=await call('LOGISTICS','PUT',`/requests/${other.id}/batches`,{approval_instance_id:v.approval_instance.id,reason:'Two vehicles for two batches',batches:items.map((b,i)=>({...b,do_number:`DO-PARALLEL-${i+1}`,requested_date:'2026-11-28'}))});
   const driver=(await db.query("INSERT INTO app_users(full_name,email,role) VALUES('Second batch driver','second@batch.invalid','DRIVER') RETURNING id")).rows[0].id;
   const otherVehicle=(await db.query("INSERT INTO vehicles(plate_number,vehicle_type,max_load_kg) VALUES('BATCH-OTHER','VAN',6) RETURNING id")).rows[0].id;
   const body={vehicle_id:vehicle,driver_id:users.DRIVER,scheduled_start:'2026-11-28T10:00:00+08:00',scheduled_end:'2026-11-28T12:00:00+08:00'};
   await call('LOGISTICS','POST',`/requests/${other.id}/schedule`,{...body,batch_id:batches[0].id},404);
   await call('LOGISTICS','POST',`/requests/${other.id}/schedule`,{...body,batch_id:plan.batches[0].id},201);
   await call('LOGISTICS','POST',`/requests/${other.id}/schedule`,{...body,batch_id:plan.batches[1].id},409);
   await call('LOGISTICS','POST',`/requests/${other.id}/schedule`,{...body,vehicle_id:otherVehicle,driver_id:driver,batch_id:plan.batches[1].id},201);
   assert.equal((await call('SALES','GET',`/requests/${other.id}`)).schedules.length,2);
  });
 } finally {if(server)await new Promise(r=>server.close(r));if(db)await db.end();await pool.end();}
});
