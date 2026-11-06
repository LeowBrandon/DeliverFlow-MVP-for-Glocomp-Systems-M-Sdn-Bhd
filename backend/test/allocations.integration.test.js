import {approveQuotationFixture} from './helpers/quotationFixture.js';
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

test('allocation handoff: approvals, reservations, external drivers and UAT notifications',{timeout:90000},async t=>{
  const schema=`df_test_alloc_${Date.now()}_${randomBytes(3).toString('hex')}`;
  let db,server;
  try {
    await pool.query(`CREATE SCHEMA ${schema}`);console.log(`Allocation test schema retained: ${schema}`);
    db=new pg.Pool({...pool.options,password:pool.options.password,options:`-c search_path=${schema} -c lock_timeout=5000`,max:10});
    const dir=new URL('../../database/migrations/',import.meta.url);
    for(const file of (await readdir(dir)).filter(n=>/^\d{3}_.+\.sql$/.test(n)).sort()) await db.query(await readFile(new URL(file,dir),'utf8'));
  // Existing scheduling regressions exercise pre-039 approval requirements.
  await db.query('ALTER TABLE delivery_requests ALTER COLUMN requires_project_cost_approval SET DEFAULT FALSE');
    await db.query(await readFile(new URL('../../database/seeds/001_demo_approval_workflows.sql',import.meta.url),'utf8'));
  // Legacy-flow regression fixtures: new-request requirements have their own batch suite.
  await db.query('ALTER TABLE delivery_requests ALTER COLUMN requires_batch_plan SET DEFAULT FALSE');
    const tokens={},users={};
    for(const role of ['SALES','PROCUREMENT','PRODUCT','LOGISTICS','MANAGEMENT','ADMIN','DRIVER']) {
      users[role]=(await db.query('INSERT INTO app_users(full_name,email,role) VALUES($1,$2,$3) RETURNING id',[`Allocation ${role}`,`allocate.${role}@test.invalid`,role])).rows[0].id;
      tokens[role]=randomBytes(32).toString('hex');await db.query("INSERT INTO api_access_tokens(user_id,token_hash,expires_at) VALUES($1,$2,NOW()+INTERVAL '1 hour')",[users[role],hashToken(tokens[role])]);
    }
    await db.query("INSERT INTO driver_contacts(driver_id,phone_e164,updated_by) VALUES($1,'+60123456789',$2)",[users.DRIVER,users.LOGISTICS]);
    const vehicle=(await db.query("INSERT INTO vehicles(plate_number,vehicle_type,max_load_kg) VALUES('ALLOC-1','VAN',1000) RETURNING id")).rows[0].id;
    await db.query("INSERT INTO delivery_pricing(delivery_type,base_cost_rm,per_kg_rm,updated_by) VALUES('PROJECT',300,0,$1),('NORMAL',300,0,$1)",[users.MANAGEMENT]);
    server=createApp(db).listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const root=`http://127.0.0.1:${server.address().port}`;
    async function call(role,method,path,body,expected=200) {
      const r=await fetch(root+'/api'+path,{method,headers:{...(role?{Authorization:`Bearer ${tokens[role]}`} : {}),'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)}),data=await r.json();
      assert.equal(r.status,expected,`${method} ${path}: ${data.error ?? r.status}`);return data;
    }
    async function create(patch={}) {return (await call('SALES','POST','/requests',requestFixture({so_number:'UAT-SO-001',customer_contact_phone:'+60000000000',customer_name:'Synthetic allocation UAT',delivery_address:'Test destination',delivery_type:'PROJECT',requested_date:'2026-11-10',shipment_weight_kg:10,...patch}),201)).request;}
    const get=async r=>call('LOGISTICS','GET',`/requests/${r.id}`);
    async function approve(r,packages=[{unit:'BX',quantity:1,gross_weight_kg:10}]) {
      let view=await get(r);
      if(view.request.priority_review_required){await call('LOGISTICS','PUT',`/requests/${r.id}/priority`,{priority:view.request.priority,urgency:view.request.urgency,approval_instance_id:view.approval_instance.id,reason:'Synthetic review'});view=await get(r)}
      await call('LOGISTICS','PUT',`/requests/${r.id}/packaging`,{packages,expected_packages:[],approval_instance_id:view.approval_instance.id});
      for(let i=0;i<5;i++) {const v=await get(r),step=v.steps.find(s=>s.status==='READY');if(!step){assert.equal(v.request.status,'APPROVED');return;}await call(step.approver_role,'POST',`/requests/${r.id}/approvals/${step.id}`,{decision:'APPROVED'});}
      assert.fail('Approval did not finish');
    }
    const input={transport_mode:'INTERNAL',vehicle_id:vehicle,driver_id:users.DRIVER,scheduled_start:'2026-11-10T10:00:00+08:00',work_end:'2026-11-10T12:00:00+08:00',confirmed_arrival:'2026-11-10T11:00:00+08:00',buffer_minutes:30,permit_status:'NOT_REQUIRED'};
    async function save(r,details=input,version=0,expected=200) {return call('LOGISTICS','PUT',`/requests/${r.id}/allocation`,{version,approval_instance_id:(await get(r)).approval_instance.id,details},expected);}
    const confirm=async(r,d,expected=201)=>{if(d.details.transport_mode==='OUTSOURCED')await approveQuotationFixture(db,root,tokens,r.id,d);return call('LOGISTICS','POST',`/requests/${r.id}/allocation/confirm`,{allocation_id:d.id,version:d.version},expected);};
    let request,draft,booking;
    await t.test('only planning roles may edit; pending drafts do not reserve or notify',async()=>{
      request=await create();const instance=(await get(request)).approval_instance.id;
      for(const role of [null,'SALES','DRIVER']) await call(role,'PUT',`/requests/${request.id}/allocation`,{version:0,approval_instance_id:instance,details:input},role?403:401);
      await save(request,{...input,role:'ADMIN'},0,400);
      draft=await save(request);await confirm(request,draft,409);
      assert.equal((await db.query('SELECT count(*) FROM delivery_schedules')).rows[0].count,'0');
      assert.equal((await db.query('SELECT count(*) FROM pod_links')).rows[0].count,'0');
      await save(request,input,0,409);
      await call('SALES','GET',`/requests/${request.id}/allocation`,undefined,403);
    });
    await t.test('confirmation atomically reserves full interval and produces a real single-use link, explicitly simulated',async()=>{
      // Hours are advisory: a day off must not block a valid approved booking.
      await db.query("UPDATE app_users SET driver_working_hours='[]'::jsonb WHERE id=$1",[users.DRIVER]);
      const drivers=await call('LOGISTICS','GET','/drivers');
      assert.deepEqual(drivers.find(row=>row.id===users.DRIVER).driver_working_hours,[]);
      await call('SALES','GET','/drivers',undefined,403);
      await approve(request);draft=await save(request,draft.details,draft.version);booking=await confirm(request,draft);
      assert.equal(booking.notification.status,'UAT_SIMULATED');assert.equal(booking.notification.recipient_phone,'+60123456789');assert.match(booking.notification.url,/\/pod\/[a-f0-9]{64}$/);
      assert.equal(new Date(booking.schedule.scheduled_end).toISOString(),'2026-11-10T04:30:00.000Z');
      await confirm(request,draft,409);
      const records=await call('LOGISTICS','GET',`/requests/${request.id}/allocation`);
      assert.equal(JSON.stringify(records).includes(booking.notification.url),false);
      const audit=JSON.stringify((await db.query('SELECT * FROM configuration_audit_records')).rows);assert.equal(audit.includes(booking.notification.url),false);
      const json=await (await fetch(booking.notification.url.replace(/^https?:\/\/[^/]+/,root).replace('/pod/','/api/pod/'))).json();assert.equal(json.delivery.request_id,request.id);
    });
    await t.test('return buffer conflicts roll back; missing driver phone rolls back booking and link',async()=>{
      const other=await create();await approve(other);const conflict=await save(other,{...input,scheduled_start:'2026-11-10T12:15:00+08:00',work_end:'2026-11-10T14:00:00+08:00',confirmed_arrival:'2026-11-10T13:00:00+08:00'});await confirm(other,conflict,409);
      assert.equal((await db.query('SELECT count(*) FROM delivery_schedules WHERE delivery_request_id=$1',[other.id])).rows[0].count,'0');
      const missing=await create();await approve(missing);const d=await save(missing,{...input,scheduled_start:'2026-11-10T16:00:00+08:00',work_end:'2026-11-10T17:00:00+08:00',confirmed_arrival:'2026-11-10T16:30:00+08:00'});
      const noPhone=(await db.query("INSERT INTO app_users(full_name,email,role) VALUES('No phone','no.phone@test.invalid','DRIVER') RETURNING id")).rows[0].id;
      const noPhoneDraft=await save(missing,{...d.details,driver_id:noPhone},d.version);await confirm(missing,noPhoneDraft,422);
      assert.equal((await db.query('SELECT count(*) FROM delivery_schedules WHERE delivery_request_id=$1',[missing.id])).rows[0].count,'0');
      await db.query("UPDATE driver_contacts SET phone_e164='+60123456789' WHERE driver_id=$1",[users.DRIVER]);
    });
    const external={...input,transport_mode:'OUTSOURCED',external_kind:'DRIVER',provider_code:'LOCAL_LINECLEAR',provider_confirmed:true,outsourcing_reason_category:'VEHICLE_UNAVAILABLE',outsourcing_reason:'Own fleet occupied',external_driver_name:'Synthetic external driver',external_driver_phone:'+60187654321'};
    let externalBooking,externalSecret;
    await t.test('new external confirmations require a supported reason category without partial reservations',async()=>{
      const r=await create();await approve(r);
      const d=await save(r,{...external,outsourcing_reason_category:null});
      const count=(await db.query('SELECT count(*) FROM delivery_schedules')).rows[0].count;
      await confirm(r,d,422);
      assert.equal((await db.query('SELECT count(*) FROM delivery_schedules')).rows[0].count,count);
      assert.equal((await db.query('SELECT status FROM logistics_allocations WHERE id=$1',[d.id])).rows[0].status,'DRAFT');
      await save(r,{...external,outsourcing_reason_category:'GUESS'},d.version,400);
    });
    await t.test('external driver needs no employee or fake vehicle, can open page/upload and submit POD',async()=>{
      const r=await create();await approve(r);const d=await save(r,external);externalBooking=await confirm(r,d);
      assert.equal(externalBooking.schedule.driver_id,null);assert.equal(externalBooking.schedule.vehicle_id,null);
      externalSecret=externalBooking.notification.url.split('/').at(-1);
      const page=await fetch(root+`/pod/${externalSecret}`);assert.equal(page.status,200);assert.match(await page.text(),/LineClear/);
      const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/HsAAAAASUVORK5CYII=','base64');
      const media=await fetch(root+`/api/pod/${externalSecret}/photos`,{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:png});assert.equal(media.status,201);
      await uploadPodPhoto(root,externalSecret);
      const done=await call(null,'POST',`/pod/${externalSecret}/submit`,{outcome:'COMPLETED',recipient_name:'Test recipient'});assert.equal(done.schedule_status,'COMPLETED');
      assert.equal((await fetch(root+`/pod/${externalSecret}`)).status,410);
    });
    await t.test('outsourced driver conflicts, provider confirmation and pending permits block confirmation',async()=>{
      const r=await create();await approve(r);let d=await save(r,external);await confirm(r,d,409);
      d=await save(r,{...external,provider_confirmed:false},d.version);await confirm(r,d,422);
      d=await save(r,{...external,permit_status:'PENDING'},d.version);await confirm(r,d,422);
      d=await save(r,{...external,provider_code:'OWN'},d.version);await confirm(r,d,422);
      d=await save(r,{...external,external_driver_phone:'+60123456789'},d.version);await confirm(r,d,409);
    });
    await t.test('courier stores tracking and provider snapshot, reserves no own fleet and generates no driver link',async()=>{
      const r=await create();await approve(r);const d=await save(r,{...external,external_kind:'COURIER',tracking_number:'TEST-TRACK-001'}),result=await confirm(r,d);
      assert.equal(result.notification,null);assert.equal(result.schedule.tracking_number,'TEST-TRACK-001');assert.equal(result.schedule.external_driver_phone,null);
      assert.equal(result.allocation.details.provider_snapshot.provider_name,'LineClear');
      assert.equal((await db.query('SELECT count(*) FROM pod_links WHERE schedule_id=$1',[result.schedule.id])).rows[0].count,'0');
      await call('LOGISTICS','POST',`/schedules/${result.schedule.id}/notification-preview`,{replace_link:true},422);
    });
    await t.test('Normal departures validated, concurrent confirmations create one booking, corrected requests invalidate drafts',async()=>{
      const normal=await create({delivery_type:'NORMAL',preferred_run:'MORNING'});await approve(normal);
      let d=await save(normal,{...external,external_kind:'COURIER',scheduled_start:'2026-11-10T11:00:00+08:00',confirmed_arrival:'2026-11-10T11:30:00+08:00'});await confirm(normal,d,422);
      d=await save(normal,{...external,external_kind:'COURIER'},d.version);
      await approveQuotationFixture(db,root,tokens,normal.id,d);
      const results=await Promise.all([201,409].map(()=>fetch(root+`/api/requests/${normal.id}/allocation/confirm`,{method:'POST',headers:{Authorization:`Bearer ${tokens.LOGISTICS}`,'Content-Type':'application/json'},body:JSON.stringify({allocation_id:d.id,version:d.version})})));
      assert.deepEqual(results.map(r=>r.status).sort(),[201,409]);
      const corrected=await create();const old=await save(corrected),view=await get(corrected);
      await call('SALES','POST',`/requests/${corrected.id}/correct`,{approval_instance_id:view.approval_instance.id,reason:'Corrected client address',request:requestFixture({so_number:'UAT-SO-001',customer_contact_phone:'+60000000000',customer_name:'Corrected',delivery_address:'New test address',delivery_type:'PROJECT',requested_date:'2026-11-10',shipment_weight_kg:10})});
      await approve(corrected);await confirm(corrected,old,409);
    });
    await t.test('replacement revokes the previous link; undo cancels and revokes the replacement',async()=>{
      const old=booking.notification.url.split('/').at(-1);
      await call('LOGISTICS','POST',`/schedules/${booking.schedule.id}/notification-preview`,{},400);
      const replacement=await call('LOGISTICS','POST',`/schedules/${booking.schedule.id}/notification-preview`,{replace_link:true},201);
      assert.equal((await fetch(root+`/pod/${old}`)).status,410);
      await call('LOGISTICS','POST',`/schedules/${booking.schedule.id}/undo`,{reason:'UAT correction'},409);
      const change=await call('LOGISTICS','POST',`/schedules/${booking.schedule.id}/change-requests`,{reason:'UAT correction',proposed_plan:'Replace the mistaken allocation',expected_revision:booking.schedule.resource_revision},201);
      assert.equal((await db.query('SELECT status FROM delivery_schedules WHERE id=$1',[booking.schedule.id])).rows[0].status,'PLANNED');
      await call('MANAGEMENT','POST',`/schedule-changes/${change.id}/decision`,{decision:'APPROVED',remarks:'Approved UAT reallocation'});
      assert.equal((await fetch(root+`/pod/${replacement.url.split('/').at(-1)}`)).status,410);
      assert.ok((await db.query('SELECT revoked_at FROM pod_links WHERE id=$1',[replacement.pod_link_id])).rows[0].revoked_at);
    });
    await t.test('shared-trip confirmation keeps stop/load accounting and automatically prepares the driver handoff',async()=>{
      const trip=await call('LOGISTICS','POST','/trips',{vehicle_id:vehicle,driver_id:users.DRIVER,delivery_zone:'Test zone',date:'2026-11-11',run:'MORNING',scheduled_end:'2026-11-11T12:00:00+08:00',max_stops:5},201);
      const r=await create({delivery_type:'NORMAL',preferred_run:'MORNING',requested_date:'2026-11-11',delivery_zone:'Test zone'});
      await call('LOGISTICS','POST',`/requests/${r.id}/trip-allocation`,{trip_id:trip.id},409);
      await approve(r);
      const result=await call('LOGISTICS','POST',`/requests/${r.id}/trip-allocation`,{trip_id:trip.id},201);
      assert.equal(result.schedule.trip_id,trip.id);assert.equal(result.notification.status,'UAT_SIMULATED');
      const secret=result.notification.url.split('/').at(-1);
      assert.equal((await fetch(root+`/pod/${secret}`)).status,200);
      assert.equal((await db.query("SELECT count(*) FROM delivery_schedules WHERE trip_id=$1 AND status<>'CANCELLED'",[trip.id])).rows[0].count,'1');
      const availability=await call('SALES','GET','/availability?date=2026-11-10');
      assert.ok(availability.runs.every(run=>run.reservations.length===0),'Outsourced bookings must not reserve own-fleet availability');
      assert.equal(JSON.stringify(availability).includes('+60187654321'),false);
    });

    await t.test('Project intake is required for all requester teams, preserved in approval, and Logistics records actual staffing separately',async()=>{
      const date='2038-02-02',base=requestFixture({so_number:'SITE-UAT',customer_name:'Synthetic site customer',delivery_address:'Synthetic event destination',customer_contact_phone:'+60123456789',delivery_type:'PROJECT',requested_date:date,shipment_weight_kg:10});
      for(const role of ['SALES','PROCUREMENT','PRODUCT']) {
        await call(role,'POST','/requests',{...base,project_details:null},400);await call(role,'POST','/requests',{...base,customer_contact_name:''},400);
        const saved=(await call(role,'POST','/requests',base,201)).request;assert.equal(saved.project_details.site_name,'Synthetic test site');assert.deepEqual((await get(saved)).approval_instance.request_snapshot.project_details,saved.project_details);
      }
      const r=await create({...base,project_details:{...base.project_details,site_name:'<script>Synthetic venue</script>'}});const times={...input,scheduled_start:date+'T10:00:00+08:00',work_end:date+'T12:00:00+08:00',confirmed_arrival:date+'T11:00:00+08:00',manpower_count:3,equipment_notes:'Logistics arranged a trolley'};
      await save(r,{...times,manpower_count:1.5},0,400);await save(r,{...times,manpower_count:-1},0,400);let plan=await save(r,times);assert.equal(plan.details.manpower_count,3);assert.equal((await get(r)).request.project_details.requested_manpower,2);
      await approve(r);plan=await save(r,times,plan.version);const booked=await confirm(r,plan);assert.equal(booked.allocation.details.manpower_count,3);assert.equal(booked.allocation.details.equipment_notes,'Logistics arranged a trolley');
      const secret=booked.notification.url.split('/').at(-1),view=await call(null,'GET','/pod/'+secret);assert.equal(view.delivery.project_details.site_name,'<script>Synthetic venue</script>');assert.equal(view.delivery.customer_contact_name,'Synthetic site PIC');
      const html=await (await fetch(root+'/pod/'+secret)).text();assert.match(html,/Site access window/);assert.match(html,/&lt;script&gt;Synthetic venue/);assert.ok(!html.includes('<script>Synthetic venue</script>'));
    });
    await t.test('own-fleet rates use the approved workbook, RM extras and SST; preserve allocation snapshots and request approvals',async()=>{
      const record=await call('LOGISTICS','GET','/fleet-rates');
      assert.equal(record.card.destinations.length,11);
      assert.equal(record.card.effective_from,'2026-11-04');
      const r=await create({destination_region:'Johor',delivery_zone:'South',requested_date:'2039-02-02'});
      const pricing={origin:'Subang',rate_version:record.version,tonnage:'3',additional_addresses:1,attendants:1};
      const path=`/requests/${r.id}/fleet-estimate`;
      const estimate=await call('LOGISTICS','POST',path,pricing);
      assert.equal(estimate.base_rm,'1750.00');
      assert.equal(estimate.subtotal_rm,'1950.00');
      assert.equal(estimate.sst_rm,'117.00');
      assert.equal(estimate.total_rm,'2067.00');
      for(const role of [null,'SALES','DRIVER'])await call(role,'POST',path,pricing,role?403:401);
      for(const patch of [{tonnage:'10'},{origin:'Klang'},{attendants:-1},{additional_addresses:0.5},{total_rm:'1.00'}])
        await call('LOGISTICS','POST',path,{...pricing,...patch},400);
      for(const region of ['Selangor','Kuala Lumpur','Putrajaya','Cyberjaya']){
        const local=await create({destination_region:region});
        const value=await call('LOGISTICS','POST',`/requests/${local.id}/fleet-estimate`,{...pricing,tonnage:'1',additional_addresses:0,attendants:0});
        assert.equal(value.total_rm,'371.00');
      }
      const unmapped=await create({destination_region:'Sabah'});
      await call('LOGISTICS','POST',`/requests/${unmapped.id}/fleet-estimate`,pricing,422);
      const times={...input,scheduled_start:'2039-02-02T10:00:00+08:00',work_end:'2039-02-02T12:00:00+08:00',confirmed_arrival:'2039-02-02T11:00:00+08:00',fleet_pricing:pricing};
      await save(r,{...times,fleet_estimate:{total_rm:'0.01'}},0,400);
      await approve(r);
      const before=await get(r),draft=await save(r,times);
      assert.equal(draft.details.fleet_estimate.total_rm,'2067.00');
      const changed=structuredClone(record.card);
      changed.additional_address_rm='200.00';
      for(const role of ['LOGISTICS','SALES','DRIVER'])await call(role,'PUT','/config/fleet-rates',{version:record.version,card:changed},403);
      await call('MANAGEMENT','PUT','/config/fleet-rates',{version:record.version,card:{...changed,sst_percent:'101'}},400);
      const updated=await call('MANAGEMENT','PUT','/config/fleet-rates',{version:record.version,card:changed});
      await call('ADMIN','PUT','/config/fleet-rates',{version:record.version,card:changed},409);
      await call('LOGISTICS','POST',path,pricing,409);
      await save(r,times,draft.version,409);
      const booking=await confirm(r,draft);
      assert.equal(booking.allocation.details.fleet_estimate.total_rm,'2067.00');
      assert.equal(booking.allocation.details.fleet_estimate.rate_version,record.version);
      const after=await get(r);
      assert.equal(after.request.estimated_cost_rm,before.request.estimated_cost_rm);
      assert.deepEqual(after.approval_instance.request_snapshot,before.approval_instance.request_snapshot);
      const fresh=await call('LOGISTICS','POST',path,{...pricing,rate_version:updated.version});
      assert.equal(fresh.total_rm,'2173.00');
      assert.equal((await db.query("SELECT count(*) FROM configuration_audit_records WHERE entity_type='own_fleet_rates'")).rows[0].count,'1');
    });
    await t.test('new Project own-fleet deliveries require independent Management cost approval per DO with immutable decisions and atomic consumption',async()=>{
      await db.query('ALTER TABLE delivery_requests ALTER COLUMN requires_project_cost_approval SET DEFAULT TRUE');
      await db.query('ALTER TABLE delivery_requests ALTER COLUMN requires_batch_plan SET DEFAULT TRUE');
      const r=await create({destination_region:'Johor',requested_date:'2040-02-02',shipment_weight_kg:10});
      assert.equal(r.requires_project_cost_approval,true);
      await approve(r,[{unit:'BX',quantity:2,gross_weight_kg:5}]);
      const view=await get(r);
      const batches=await call('LOGISTICS','PUT',`/requests/${r.id}/batches`,{
        approval_instance_id:view.approval_instance.id,expected_batch_ids:[],reason:'Synthetic project batches',
        batches:[1,2].map(i=>({do_number:'PROJECT-COST-DO-'+i,weight_kg:5,requested_date:'2040-02-02',quantities:[1]})),
      });
      const rates=await call('LOGISTICS','GET','/fleet-rates');
      const details={...input,scheduled_start:'2040-02-02T10:00:00+08:00',work_end:'2040-02-02T12:00:00+08:00',confirmed_arrival:'2040-02-02T11:00:00+08:00',
        fleet_pricing:{origin:'Subang',rate_version:rates.version,tonnage:'3',additional_addresses:1,attendants:1}};
      const savePlan=(body,version=0,batch=batches.batches[0])=>call('LOGISTICS','PUT',`/requests/${r.id}/allocation`,
        {version,approval_instance_id:view.approval_instance.id,batch_id:batch.id,details:body});
      let d=await savePlan(details);
      const submitCost=(draft=d,expected=201)=>call('LOGISTICS','POST',`/requests/${r.id}/project-fleet-costs`,
        {allocation_id:draft.id,allocation_version:draft.version},expected);
      const decideCost=(cost,decision='APPROVED',remarks='Reviewed fleet cost',role='MANAGEMENT',expected=200)=>
        call(role,'POST',`/project-fleet-costs/${cost.id}/decision`,{decision,remarks},expected);
      const book=(draft=d,expected=201)=>call('LOGISTICS','POST',`/requests/${r.id}/allocation/confirm`,
        {allocation_id:draft.id,version:draft.version},expected);
      await book(d,409);
      await call('ADMIN','POST',`/requests/${r.id}/schedule`,{vehicle_id:vehicle,driver_id:users.DRIVER,batch_id:batches.batches[0].id,
        scheduled_start:details.scheduled_start,scheduled_end:details.work_end},409);
      await call('LOGISTICS','POST',`/requests/${r.id}/schedule`,{vehicle_id:vehicle,driver_id:users.DRIVER,batch_id:batches.batches[0].id,
        scheduled_start:details.scheduled_start,scheduled_end:details.work_end},409);
      let cost=await submitCost();
      await submitCost(d,409);
      await decideCost(cost,'APPROVED','Forged role','LOGISTICS',403);
      await decideCost(cost,'APPROVED','Admin cannot bypass','ADMIN',403);
      await decideCost(cost,'REJECTED','','MANAGEMENT',400);
      await decideCost(cost,'REJECTED','Check staffing charge');
      const rejectedNotice=(await call('LOGISTICS','GET','/status-notifications')).find(n=>String(n.details.cost_id)===String(cost.id));
      assert.equal(rejectedNotice.event_type,'COST_REJECTED');
      assert.equal(rejectedNotice.details.remarks,'Check staffing charge');
      assert.equal(rejectedNotice.details.cost_kind,'project-fleet-cost');
      await book(d,409);
      cost=await submitCost();
      await db.query("UPDATE app_users SET role='MANAGEMENT' WHERE id=$1",[users.LOGISTICS]);
      await decideCost(cost,'APPROVED','Self approval','LOGISTICS',403);
      await db.query("UPDATE app_users SET role='LOGISTICS' WHERE id=$1",[users.LOGISTICS]);
      await decideCost(cost);
      d=await savePlan(details,d.version);
      const list=()=>call('MANAGEMENT','GET',`/project-fleet-costs?request_id=${r.id}`);
      assert.equal((await list()).approvals[0].status,'APPROVED');
      const amended={...details,equipment_notes:'Add confirmed handling arrangements'};
      d=await savePlan(amended,d.version);
      assert.equal((await list()).approvals[0].status,'SUPERSEDED');
      assert.equal((await list()).approvals[0].decided_by,users.MANAGEMENT);
      await book(d,409);
      cost=await submitCost();
      await decideCost(cost);
      const repriced={...amended,fleet_pricing:{...details.fleet_pricing,attendants:2}};
      const previousAmount=d.details.fleet_estimate.total_rm;
      d=await savePlan(repriced,d.version);
      assert.notEqual(d.details.fleet_estimate.total_rm,previousAmount);
      assert.equal((await list()).approvals[0].status,'SUPERSEDED');
      await book(d,409);
      cost=await submitCost();
      await decideCost(cost);
      await db.query(`CREATE FUNCTION fail_project_cost_audit() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN IF NEW.entity_type='project_fleet_cost' AND NEW.after_value->>'status'='USED' THEN
        RAISE EXCEPTION 'Injected cost consumption audit failure'; END IF; RETURN NEW; END $$;
        CREATE TRIGGER reject_project_cost_audit BEFORE INSERT ON configuration_audit_records
        FOR EACH ROW EXECUTE FUNCTION fail_project_cost_audit()`);
      await book(d,500);
      assert.equal((await list()).approvals[0].status,'APPROVED');
      assert.equal((await db.query('SELECT count(*) FROM delivery_schedules WHERE delivery_request_id=$1',[r.id])).rows[0].count,'0');
      await db.query('DROP TRIGGER reject_project_cost_audit ON configuration_audit_records');
      const results=await Promise.all([0,1].map(()=>fetch(root+`/api/requests/${r.id}/allocation/confirm`,{
        method:'POST',headers:{Authorization:`Bearer ${tokens.LOGISTICS}`,'Content-Type':'application/json'},
        body:JSON.stringify({allocation_id:d.id,version:d.version}),
      })));
      assert.deepEqual(results.map(result=>result.status).sort(),[201,409]);
      const used=(await list()).approvals[0];
      assert.equal(used.status,'USED');
      const approvedNotice=(await call('LOGISTICS','GET','/status-notifications')).find(n=>String(n.details.cost_id)===String(cost.id));
      assert.equal(approvedNotice.event_type,'COST_APPROVED');
      assert.equal(approvedNotice.details.amount_rm,used.amount_rm);
      assert.equal(used.amount_rm,d.details.fleet_estimate.total_rm);
      assert.equal((await db.query('SELECT project_cost_approval_id FROM delivery_schedules WHERE id=$1',[used.used_schedule_id])).rows[0].project_cost_approval_id,cost.id);
      const second=await savePlan({...details,scheduled_start:'2040-02-03T10:00:00+08:00',work_end:'2040-02-03T12:00:00+08:00',confirmed_arrival:'2040-02-03T11:00:00+08:00'},0,batches.batches[1]);
      await book(second,409);
      await assert.rejects(db.query("UPDATE project_fleet_cost_approvals SET amount_rm=0 WHERE id=$1",[cost.id]),/immutable/);
      await assert.rejects(db.query('DELETE FROM project_fleet_cost_approvals WHERE id=$1',[cost.id]),/immutable/);
    });
  } finally {if(server) await new Promise(r=>server.close(r));if(db) await db.end();await pool.end();}
});
