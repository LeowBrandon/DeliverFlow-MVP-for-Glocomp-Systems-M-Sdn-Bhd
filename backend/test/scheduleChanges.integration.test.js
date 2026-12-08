import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import pg from 'pg';
import pool from '../src/config/db.js';
import {createApp} from '../server.js';
import {hashToken} from '../src/auth.js';
import {correctScheduleResources,decideScheduleRelease} from '../src/services/scheduleChanges.js';

test('schedule changes: 30-minute corrections and Management-controlled reallocation',{timeout:90000},async t=>{
 const schema=`df_changes_${Date.now()}_${randomBytes(3).toString('hex')}`;let db,server;
 try {
  await pool.query(`CREATE SCHEMA ${schema}`);console.log('Schedule-change schema retained:',schema);
  db=new pg.Pool({...pool.options,password:pool.options.password,options:`-c search_path=${schema}`});
  const dir=new URL('../../database/migrations/',import.meta.url);
  for(const f of (await readdir(dir)).filter(f=>/^\d{3}_.*\.sql$/.test(f)).sort())await db.query(await readFile(new URL(f,dir),'utf8'));
  const users={},tokens={};
  for(const role of ['SALES','PROCUREMENT','PRODUCT','LOGISTICS','MANAGEMENT','ADMIN','DRIVER']){
   users[role]=(await db.query('INSERT INTO app_users(full_name,email,role) VALUES($1,$2,$1) RETURNING id',[role,role+'@changes.test.invalid'])).rows[0].id;
   tokens[role]=randomBytes(32).toString('hex');await db.query("INSERT INTO api_access_tokens(user_id,token_hash,expires_at) VALUES($1,$2,NOW()+INTERVAL '1 hour')",[users[role],hashToken(tokens[role])]);
  }
  server=createApp(db).listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const root=`http://127.0.0.1:${server.address().port}/api`;
  async function call(role,method,path,body,expected=200){const res=await fetch(root+path,{method,headers:{...(role?{Authorization:`Bearer ${tokens[role]}`} : {}),'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)}),data=await res.json();assert.equal(res.status,expected,`${path}: ${data.error??res.status}`);return data;}
  let serial=0;
  async function fixture(){
   const n=++serial;
   const driver=(await db.query("INSERT INTO app_users(full_name,email,role) VALUES($1,$2,'DRIVER') RETURNING id",['Replacement driver',`driver-${n}@changes.test.invalid`])).rows[0].id;
   const vehicles=[];for(let i=0;i<3;i++)vehicles.push((await db.query("INSERT INTO vehicles(plate_number,vehicle_type,max_load_kg) VALUES($1,'VAN',1000) RETURNING id",[`CHANGE-${n}-${i}`])).rows[0].id);
   const request=(await db.query(`INSERT INTO delivery_requests(requested_by,customer_name,delivery_address,delivery_type,requested_date,status,shipment_weight_kg,so_number,requires_batch_plan,priority_review_required)
     VALUES($1,'Synthetic correction customer','Synthetic address','PROJECT','2038-01-01','APPROVED',10,$2,FALSE,FALSE) RETURNING *`,[users.SALES,'SO-CHANGE-'+n])).rows[0];
   const schedule=(await db.query("INSERT INTO delivery_schedules(delivery_request_id,vehicle_id,scheduled_start,scheduled_end,scheduled_by) VALUES($1,$2,'2038-01-01T09:00:00+08:00','2038-01-01T10:00:00+08:00',$3) RETURNING *",[request.id,vehicles[0],users.LOGISTICS])).rows[0];
   const body={vehicle_id:vehicles[1],driver_id:driver,expected_revision:1,reason:'Wrong vehicle selected'};
   return {request,schedule,vehicles,driver,body};
  }
  const row=async s=>(await db.query('SELECT * FROM delivery_schedules WHERE id=$1',[s.id])).rows[0];
  const proposal=async(f,role='LOGISTICS')=>call(role,'POST',`/schedules/${f.schedule.id}/change-requests`,{reason:'Customer appointment must move',proposed_plan:'Tomorrow, same departure, subject to resource availability',expected_revision:(await row(f.schedule)).resource_revision},201);
  const decision=(c,role='MANAGEMENT',value='APPROVED',expected=200)=>call(role,'POST',`/schedule-changes/${c.id}/decision`,{decision:value,remarks:'Reviewed replacement arrangement'},expected);

  await t.test('only Logistics can correct; client dates, roles and revisions cannot bypass server controls',async()=>{
   const f=await fixture(),path=`/schedules/${f.schedule.id}/resources`;
   for(const role of [null,'SALES','PROCUREMENT','PRODUCT','MANAGEMENT','ADMIN','DRIVER'])await call(role,'PUT',path,f.body,role?403:401);
   await assert.rejects(correctScheduleResources(db,{id:users.ADMIN,role:'ADMIN'},f.schedule.id,f.body),/Only Logistics/);
   for(const patch of [{scheduled_start:'2039-01-01T10:00:00+08:00'},{reason:''},{expected_revision:0},{role:'LOGISTICS'}])await call('LOGISTICS','PUT',path,{...f.body,...patch},400);
   await call('LOGISTICS','PUT',path,{...f.body,expected_revision:2},409);
   for(const role of ['LOGISTICS','MANAGEMENT','ADMIN'])await call(role,'POST',`/schedules/${f.schedule.id}/undo`,{reason:'Claimed misclick'},409);
   assert.deepEqual(await row(f.schedule),f.schedule);
  });
  await t.test('within 30 minutes changes only resources, preserves booking time/history, and notifies Sales',async()=>{
   const f=await fixture();await db.query("UPDATE delivery_schedules SET created_at=clock_timestamp()-INTERVAL '29 minutes' WHERE id=$1",[f.schedule.id]);
   const before=await row(f.schedule),saved=await call('LOGISTICS','PUT',`/schedules/${f.schedule.id}/resources`,f.body);
   assert.equal(saved.vehicle_id,f.vehicles[1]);assert.equal(saved.driver_id,f.driver);assert.equal(saved.resource_revision,2);
   assert.equal(saved.scheduled_start,before.scheduled_start.toISOString());assert.equal(saved.scheduled_end,before.scheduled_end.toISOString());
   assert.equal(saved.created_at,before.created_at.toISOString());assert.equal(saved.status,'PLANNED');
   const audit=(await db.query("SELECT * FROM configuration_audit_records WHERE entity_type='schedule' AND entity_id=$1",[saved.id])).rows[0];
   assert.equal(audit.before_value.vehicle_id,f.vehicles[0]);assert.equal(audit.after_value.vehicle_id,f.vehicles[1]);
   const notices=(await db.query('SELECT * FROM request_amendment_notifications WHERE delivery_request_id=$1',[f.request.id])).rows;
   assert.equal(notices.length,1);assert.equal(notices[0].recipient_id,users.SALES);assert.equal(notices[0].changes[0].field,'delivery_arrangements');
   await call('LOGISTICS','PUT',`/schedules/${f.schedule.id}/resources`,f.body,409);
  });
  await t.test('batch weight is authoritative and confirmed allocation details stay aligned with audited resource corrections',async()=>{
   const f=await fixture();
   await db.query('UPDATE delivery_requests SET shipment_weight_kg=100 WHERE id=$1',[f.request.id]);
   const batch=(await db.query(`INSERT INTO delivery_batches(delivery_request_id,batch_number,do_number,weight_kg,packages,requested_date,created_by)
     VALUES($1,1,'DO-CORRECTION',2,'[{"unit":"BX","quantity":1,"gross_weight_kg":2}]','2038-01-01',$2) RETURNING id`,[f.request.id,users.LOGISTICS])).rows[0];
   await db.query('UPDATE delivery_schedules SET batch_id=$2 WHERE id=$1',[f.schedule.id,batch.id]);
   await db.query('UPDATE vehicles SET max_load_kg=5 WHERE id=$1',[f.vehicles[1]]);
   const workflow=(await db.query("INSERT INTO approval_workflows(name,priority,is_active) VALUES('Correction fixture',1,TRUE) RETURNING id")).rows[0];
   const approval=(await db.query("INSERT INTO delivery_approval_instances(delivery_request_id,source_workflow_id,workflow_name_snapshot,conditions_snapshot,request_snapshot) VALUES($1,$2,'Correction fixture','{}','{}') RETURNING id",[f.request.id,workflow.id])).rows[0];
   const allocation=(await db.query(`INSERT INTO logistics_allocations(delivery_request_id,approval_instance_id,status,schedule_id,details,updated_by,batch_id)
     VALUES($1,$2,'CONFIRMED',$3,$4,$5,$6) RETURNING id`,[f.request.id,approval.id,f.schedule.id,JSON.stringify({vehicle_id:f.vehicles[0],driver_id:null}),users.LOGISTICS,batch.id])).rows[0];
   await call('LOGISTICS','PUT',`/schedules/${f.schedule.id}/resources`,f.body);
   const updated=(await db.query('SELECT * FROM logistics_allocations WHERE id=$1',[allocation.id])).rows[0];
   assert.equal(updated.details.vehicle_id,f.vehicles[1]);assert.equal(updated.details.driver_id,f.driver);assert.equal(updated.version,2);
   const audit=(await db.query("SELECT before_value,after_value FROM configuration_audit_records WHERE entity_type='allocation' AND entity_id=$1",[allocation.id])).rows[0];
   assert.equal(audit.before_value.details.vehicle_id,f.vehicles[0]);assert.equal(audit.after_value.details.vehicle_id,f.vehicles[1]);
  });
  await t.test('window does not reset; over 30 minutes, departure, shared trips, evidence and every historical driver link block direct edits',async()=>{
   for(const kind of ['expired','future-created','started-time','shared','photo','link','revoked-link']){
    const f=await fixture();
    if(kind==='expired')await db.query("UPDATE delivery_schedules SET created_at=clock_timestamp()-INTERVAL '30 minutes 1 second' WHERE id=$1",[f.schedule.id]);
    if(kind==='future-created')await db.query("UPDATE delivery_schedules SET created_at=clock_timestamp()+INTERVAL '1 minute' WHERE id=$1",[f.schedule.id]);
    if(kind==='started-time')await db.query("UPDATE delivery_schedules SET scheduled_start=clock_timestamp()-INTERVAL '1 minute' WHERE id=$1",[f.schedule.id]);
    if(kind==='shared'){
     const trip=(await db.query("INSERT INTO delivery_trips(vehicle_id,driver_id,delivery_zone,scheduled_start,scheduled_end,max_stops,created_by) VALUES($1,$2,'Local','2038-01-01T09:00:00+08:00','2038-01-01T10:00:00+08:00',5,$3) RETURNING id",[f.vehicles[0],f.driver,users.LOGISTICS])).rows[0];
     await db.query('UPDATE delivery_schedules SET trip_id=$2 WHERE id=$1',[f.schedule.id,trip.id]);
    }
    if(kind==='photo')await db.query("INSERT INTO pod_photos(schedule_id,storage_ref,mime_type,byte_size) VALUES($1,'synthetic-private-reference','image/jpeg',1)",[f.schedule.id]);
    if(kind.includes('link'))await db.query("INSERT INTO pod_links(schedule_id,token_hash,expires_at,created_by,revoked_at) VALUES($1,$2,NOW()-INTERVAL '1 minute',$3,$4)",[f.schedule.id,hashToken(randomBytes(32).toString('hex')),users.LOGISTICS,kind==='revoked-link'?new Date():null]);
    const before=await row(f.schedule);await call('LOGISTICS','PUT',`/schedules/${f.schedule.id}/resources`,f.body,409);assert.deepEqual(await row(f.schedule),before);
   }
  });
  await t.test('capacity, driver role, activity, internal/external driver overlap and shared-trip reservations are rechecked without releasing original resources',async()=>{
   const f=await fixture(),path=`/schedules/${f.schedule.id}/resources`;
   await db.query('UPDATE vehicles SET max_load_kg=1 WHERE id=$1',[f.vehicles[1]]);await call('LOGISTICS','PUT',path,f.body,422);
   await db.query('UPDATE vehicles SET max_load_kg=1000,capacity_confirmed=FALSE WHERE id=$1',[f.vehicles[1]]);await call('LOGISTICS','PUT',path,f.body,422);
   await db.query('UPDATE vehicles SET capacity_confirmed=TRUE,is_active=FALSE WHERE id=$1',[f.vehicles[1]]);await call('LOGISTICS','PUT',path,f.body,422);
   await db.query('UPDATE vehicles SET is_active=TRUE WHERE id=$1',[f.vehicles[1]]);await call('LOGISTICS','PUT',path,{...f.body,driver_id:users.SALES},422);
   const other=await fixture();await db.query('UPDATE delivery_schedules SET driver_id=$2 WHERE id=$1',[other.schedule.id,f.driver]);
   await call('LOGISTICS','PUT',path,f.body,409);
   await db.query("UPDATE delivery_schedules SET status='CANCELLED' WHERE id=$1",[other.schedule.id]);
   await db.query("INSERT INTO driver_contacts(driver_id,phone_e164,updated_by) VALUES($1,'+60111111111',$2)",[f.driver,users.LOGISTICS]);
   const external=await fixture();await db.query("UPDATE delivery_schedules SET vehicle_id=NULL,transport_mode='OUTSOURCED',provider_name='Synthetic provider',external_driver_phone='+60111111111' WHERE id=$1",[external.schedule.id]);
   await call('LOGISTICS','PUT',path,f.body,409);
   await db.query("UPDATE delivery_schedules SET status='CANCELLED' WHERE id=$1",[external.schedule.id]);
   await db.query("INSERT INTO delivery_trips(vehicle_id,driver_id,delivery_zone,scheduled_start,scheduled_end,max_stops,created_by) VALUES($1,$2,'Local','2038-01-01T09:00:00+08:00','2038-01-01T10:00:00+08:00',5,$3)",[f.vehicles[1],f.driver,users.LOGISTICS]);
   await call('LOGISTICS','PUT',path,f.body,409);
   assert.equal((await row(f.schedule)).vehicle_id,f.vehicles[0]);
  });
  await t.test('concurrent corrections accept exactly one revision',async()=>{
   const f=await fixture();const results=await Promise.all([f.vehicles[1],f.vehicles[2]].map(vehicle_id=>fetch(root+`/schedules/${f.schedule.id}/resources`,{method:'PUT',headers:{Authorization:`Bearer ${tokens.LOGISTICS}`,'Content-Type':'application/json'},body:JSON.stringify({...f.body,vehicle_id})})));
   assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);assert.equal((await row(f.schedule)).resource_revision,2);
  });
  await t.test('pending approval preserves reservation and links; only Management approval releases it and records the decision',async()=>{
   const f=await fixture();
   const link=(await db.query("INSERT INTO pod_links(schedule_id,token_hash,expires_at,created_by) VALUES($1,$2,NOW()+INTERVAL '1 hour',$3) RETURNING id",[f.schedule.id,hashToken(randomBytes(32).toString('hex')),users.LOGISTICS])).rows[0];
   const c=await proposal(f);assert.deepEqual(await row(f.schedule),f.schedule);
   assert.equal((await db.query('SELECT revoked_at FROM pod_links WHERE id=$1',[link.id])).rows[0].revoked_at,null);
   assert.equal((await call('MANAGEMENT','GET','/schedule-changes')).find(r=>r.id===c.id).proposed_plan,c.proposed_plan);
   await call('LOGISTICS','PUT',`/schedules/${f.schedule.id}/resources`,f.body,409);
   await call('LOGISTICS','POST',`/schedules/${f.schedule.id}/change-requests`,{reason:'Duplicate',proposed_plan:'Duplicate',expected_revision:1},409);
   for(const role of [null,'SALES','PROCUREMENT','PRODUCT','LOGISTICS','ADMIN','DRIVER'])await decision(c,role,'APPROVED',role?403:401);
   await assert.rejects(decideScheduleRelease(db,{id:users.ADMIN,role:'ADMIN'},c.id,{decision:'APPROVED',remarks:'Bypass'}),/Only Management/);
   const saved=await decision(c);assert.equal(saved.decided_by,users.MANAGEMENT);assert.equal(saved.status,'APPROVED');
   assert.equal((await row(f.schedule)).status,'CANCELLED');assert.ok((await db.query('SELECT revoked_at FROM pod_links WHERE id=$1',[link.id])).rows[0].revoked_at);
   assert.equal((await db.query('SELECT count(*) FROM request_amendment_notifications WHERE delivery_request_id=$1',[f.request.id])).rows[0].count,'1');
   await decision(c,'MANAGEMENT','APPROVED',409);
   await call('SALES','GET','/schedule-changes',undefined,403);
  });
  await t.test('rejection keeps original booking; self approval is forbidden; stale or started bookings cannot be released',async()=>{
   const f=await fixture(),c=await proposal(f);await decision(c,'MANAGEMENT','REJECTED');assert.deepEqual(await row(f.schedule),f.schedule);
   const own=await proposal(f,'MANAGEMENT');await decision(own,'MANAGEMENT','APPROVED',403);
   const stale=await fixture(),change=await proposal(stale);await db.query('UPDATE delivery_schedules SET driver_id=$2 WHERE id=$1',[stale.schedule.id,stale.driver]);await decision(change,'MANAGEMENT','APPROVED',409);
   assert.equal((await row(stale.schedule)).status,'PLANNED');await decision(change,'MANAGEMENT','REJECTED');
   for(const status of ['IN_PROGRESS','COMPLETED','CANCELLED']){
    const f=await fixture(),c=await proposal(f);await db.query('UPDATE delivery_schedules SET status=$2 WHERE id=$1',[f.schedule.id,status]);await decision(c,'MANAGEMENT','APPROVED',409);await decision(c,'MANAGEMENT','REJECTED');
   }
  });
  await t.test('audit failure rolls back both correction and approved release, including notifications and link revocation',async()=>{
   const f=await fixture(),c=await proposal(f);
   const link=(await db.query("INSERT INTO pod_links(schedule_id,token_hash,expires_at,created_by) VALUES($1,$2,NOW()+INTERVAL '1 hour',$3) RETURNING id",[f.schedule.id,hashToken(randomBytes(32).toString('hex')),users.LOGISTICS])).rows[0];
   // A new link changes no schedule fields, and must survive an approval rollback.
   const count=(await db.query('SELECT count(*) FROM request_amendment_notifications')).rows[0].count;
   await db.query("CREATE FUNCTION fail_schedule_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.entity_type='schedule' THEN RAISE EXCEPTION 'synthetic audit failure'; END IF; RETURN NEW; END $$");
   await db.query('CREATE TRIGGER fail_schedule_audit BEFORE INSERT ON configuration_audit_records FOR EACH ROW EXECUTE FUNCTION fail_schedule_audit()');
   await decision(c,'MANAGEMENT','APPROVED',500);assert.deepEqual(await row(f.schedule),f.schedule);
   assert.equal((await db.query('SELECT status FROM schedule_change_requests WHERE id=$1',[c.id])).rows[0].status,'PENDING');
   assert.equal((await db.query('SELECT revoked_at FROM pod_links WHERE id=$1',[link.id])).rows[0].revoked_at,null);
   const separate=await fixture();await call('LOGISTICS','PUT',`/schedules/${separate.schedule.id}/resources`,separate.body,500);assert.deepEqual(await row(separate.schedule),separate.schedule);
   assert.equal((await db.query('SELECT count(*) FROM request_amendment_notifications')).rows[0].count,count);
   await db.query('DROP TRIGGER fail_schedule_audit ON configuration_audit_records');
  });
 } finally {if(server)await new Promise(r=>server.close(r));if(db)await db.end();await pool.end();}
});
