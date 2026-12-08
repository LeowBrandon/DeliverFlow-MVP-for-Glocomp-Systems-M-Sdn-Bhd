import {requestFixture} from './helpers/projectFixture.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import pg from 'pg';
import pool from '../src/config/db.js';
import {createApp} from '../server.js';
import {hashToken} from '../src/auth.js';

test('request amendments notify only the original requester atomically, without confirmation',{timeout:60000},async t=>{
 const schema=`df_updates_${Date.now()}_${randomBytes(3).toString('hex')}`;let db,server;
 try {
  await pool.query(`CREATE SCHEMA ${schema}`);console.log(`Amendment test schema retained: ${schema}`);
  db=new pg.Pool({...pool.options,password:pool.options.password,options:`-c search_path=${schema}`,max:10});
  const dir=new URL('../../database/migrations/',import.meta.url);
  for(const f of (await readdir(dir)).filter(f=>/^\d{3}_.+\.sql$/.test(f)).sort())await db.query(await readFile(new URL(f,dir),'utf8'));
  await db.query(await readFile(new URL('../../database/seeds/001_demo_approval_workflows.sql',import.meta.url),'utf8'));
  const users={},tokens={};
  for(const role of ['SALES','PROCUREMENT','PRODUCT','LOGISTICS','MANAGEMENT','ADMIN','DRIVER','OTHER_SALES']){
   const actual=role==='OTHER_SALES'?'SALES':role;
   users[role]=(await db.query('INSERT INTO app_users(full_name,email,role) VALUES($1,$2,$3) RETURNING id',[`Synthetic ${role}`,`${role}@updates.invalid`,actual])).rows[0].id;
   tokens[role]=randomBytes(32).toString('hex');await db.query("INSERT INTO api_access_tokens(user_id,token_hash,expires_at) VALUES($1,$2,NOW()+INTERVAL '1 hour')",[users[role],hashToken(tokens[role])]);
  }
  await db.query("INSERT INTO delivery_pricing(delivery_type,base_cost_rm,per_kg_rm,updated_by) VALUES('PROJECT',300,0,$1)",[users.MANAGEMENT]);
  server=createApp(db).listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const root=`http://127.0.0.1:${server.address().port}`;
  async function call(role,method,path,body,expected=200){const r=await fetch(root+'/api'+path,{method,headers:{...(role?{Authorization:`Bearer ${tokens[role]}`} : {}),'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});const data=await r.json();assert.equal(r.status,expected,`${method} ${path}: ${data.error ?? r.status}`);return data;}
  const input=requestFixture({so_number:'SO-NOTIFY',customer_contact_phone:'+60000000000',po_number:'PO-NOTIFY',customer_name:'Synthetic amendment',delivery_address:'Original address',delivery_type:'PROJECT',requested_date:'2026-11-22',shipment_weight_kg:10});
  const create=async(role='SALES')=>(await call(role,'POST','/requests',input,201)).request;
  const detail=r=>call('LOGISTICS','GET',`/requests/${r.id}`);
  const feed=role=>call(role,'GET','/request-updates');
  const count=async()=>Number((await db.query('SELECT count(*) FROM request_amendment_notifications')).rows[0].count);
  const correct=async(r,patch={},actor='LOGISTICS',expected=200)=>call(actor,'POST',`/requests/${r.id}/correct`,{request:{...input,...patch},reason:'Customer timing amended',approval_instance_id:(await detail(r)).approval_instance.id},expected);
  const packaging=async(r,packages,reason='Measured packages',expected=200)=>{const v=await detail(r);return call('LOGISTICS','PUT',`/requests/${r.id}/packaging`,{packages,expected_packages:v.request.packages,approval_instance_id:v.approval_instance.id,reason},expected);};
  const priority=async(r,p='HIGH',u='URGENT',role='LOGISTICS',expected=200)=>call(role,'PUT',`/requests/${r.id}/priority`,{priority:p,urgency:u,reason:'Review timing',approval_instance_id:(await detail(r)).approval_instance.id},expected);
  let request;
  await t.test('corrections show changed fields, dates, actor and reason to Sales only',async()=>{
   request=await create();await correct(request,{delivery_address:'Updated address',requested_date:'2026-11-24'});
   const rows=await feed('SALES');assert.equal(rows.length,1);const n=rows[0];
   assert.equal(n.actor_name,'Synthetic LOGISTICS');assert.equal(n.actor_role,'LOGISTICS');assert.equal(n.reason,'Customer timing amended');assert.equal(n.order_snapshot.so_number,'SO-NOTIFY');assert.ok(n.created_at);
   assert.deepEqual(n.changes.find(c=>c.field==='delivery_address'),{field:'delivery_address',label:'Delivery address',before:'Original address',after:'Updated address'});
   assert.deepEqual(n.changes.find(c=>c.field==='requested_date'),{field:'requested_date',label:'Requested date',before:'2026-11-22',after:'2026-11-24'});
   assert.equal(JSON.stringify(n).includes('pricing_snapshot'),false);
   for(const role of ['OTHER_SALES','PROCUREMENT','PRODUCT','LOGISTICS','MANAGEMENT','ADMIN'])assert.equal((await feed(role)).length,0);
   await call(null,'GET','/request-updates',undefined,401);await call('DRIVER','GET','/request-updates',undefined,403);
   await call('OTHER_SALES','GET',`/request-updates?recipient_id=${users.SALES}`,undefined,400);
  });
  await t.test('no-op corrections, requester self-corrections and unchanged review values do not notify',async()=>{
   const n=await count();await correct(request,{delivery_address:'Updated address',requested_date:'2026-11-24'});assert.equal(await count(),n);
   await correct(request,{},'SALES');assert.equal(await count(),n);
   await priority(request,'NORMAL','NORMAL');assert.equal(await count(),n);
   const v=await detail(request);assert.equal(v.request.priority_review_required,false);
  });
  await t.test('packaging and Management priority changes notify; identical packaging does not',async()=>{
   const packages=[{unit:'BX',quantity:2,gross_weight_kg:5,length_cm:10,width_cm:20,height_cm:30}];
   const before=await count();await packaging(request,packages);assert.equal(await count(),before+1);
   const n=(await feed('SALES'))[0];assert.equal(n.amendment_type,'PACKAGING');assert.deepEqual(n.changes[0].before,[]);assert.equal(n.changes[0].after[0].quantity,2);
   await packaging(request,packages);assert.equal(await count(),before+1);
   await priority(request,'HIGH','URGENT','MANAGEMENT');const latest=(await feed('SALES'))[0];
   assert.equal(latest.actor_role,'MANAGEMENT');assert.equal(latest.amendment_type,'PRIORITY');assert.equal(latest.changes.length,2);
   // Notification is informational: normal approval continues without acknowledgement.
   const v=await detail(request);await call('LOGISTICS','POST',`/requests/${request.id}/approvals/${v.steps.find(s=>s.approver_role==='LOGISTICS').id}`,{decision:'APPROVED'});
  });
  await t.test('Procurement and Product receive their own amendments',async()=>{
   for(const role of ['PROCUREMENT','PRODUCT']){const r=await create(role);await correct(r,{requirements:'Handle with care'});const n=(await feed(role))[0];assert.equal(n.delivery_request_id,r.id);assert.equal(n.changes[0].field,'requirements');}
  });
  await t.test('invalid or stale saves never create notifications',async()=>{
   const r=await create(),v=await detail(r),n=await count();
   await call('LOGISTICS','POST',`/requests/${r.id}/correct`,{request:{...input,requested_date:'invalid'},reason:'Invalid',approval_instance_id:v.approval_instance.id},400);
   await call('LOGISTICS','PUT',`/requests/${r.id}/packaging`,{packages:[{unit:'BX',quantity:1,gross_weight_kg:1}],expected_packages:[],approval_instance_id:'999999',reason:'Stale'},409);
   assert.equal(await count(),n);
  });
  await t.test('notification failure rolls back the request, approval cycle and audit together',async()=>{
   const r=await create(),before=await detail(r),n=await count();
   await db.query("CREATE FUNCTION fail_update_notice() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Injected notification failure'; END $$; CREATE TRIGGER reject_notice BEFORE INSERT ON request_amendment_notifications FOR EACH ROW EXECUTE FUNCTION fail_update_notice()");
   await correct(r,{delivery_address:'Must roll back'},'LOGISTICS',500);
   await packaging(r,[{unit:'BX',quantity:1,gross_weight_kg:1}],'Must roll back',500);
   await priority(r,'HIGH','URGENT','LOGISTICS',500);
   const after=await detail(r);assert.equal(after.request.delivery_address,before.request.delivery_address);assert.deepEqual(after.request.packages,[]);assert.equal(after.request.priority,'NORMAL');assert.equal(after.approval_instance.id,before.approval_instance.id);assert.equal(after.changes.length,before.changes.length);assert.equal(await count(),n);
   await db.query('DROP TRIGGER reject_notice ON request_amendment_notifications');
  });
  await t.test('notification snapshots cannot be changed or deleted',async()=>{
   await assert.rejects(db.query("UPDATE request_amendment_notifications SET reason='overwrite'"),/immutable/);
   await assert.rejects(db.query('DELETE FROM request_amendment_notifications'),/immutable/);
  });

  await t.test('Logistics site amendments notify the requester and retain the original approval site requirements',async()=>{
   const r=await create(),old=await detail(r),changed={...input.project_details,site_name:'Amended event site',requested_manpower:4};
   await correct(r,{project_details:changed,customer_contact_name:'Amended site PIC'});const current=await detail(r);assert.equal(current.request.project_details.site_name,changed.site_name);assert.equal(current.previous_approvals.find(a=>a.id===old.approval_instance.id).request_snapshot.project_details.site_name,input.project_details.site_name);
   const notice=(await feed('SALES')).find(n=>n.delivery_request_id===r.id);assert.ok(notice.changes.some(c=>c.field==='project_details'&&c.after.site_name===changed.site_name));assert.ok(notice.changes.some(c=>c.field==='customer_contact_name'&&c.after==='Amended site PIC'));
  });
  await t.test('Logistics breakdown alerts group open bookings by requester and preserve assignments',async()=>{
   const sales=await create(), procurement=await create('PROCUREMENT'), finished=await create('OTHER_SALES');
   await db.query("UPDATE delivery_requests SET status='APPROVED' WHERE id=ANY($1::bigint[])",[[sales.id,procurement.id,finished.id]]);
   const vehicle=(await db.query("INSERT INTO vehicles(plate_number,vehicle_type,max_load_kg) VALUES('BREAKDOWN-UAT','VAN',1000) RETURNING id")).rows[0].id;
   async function booking(requestId,batch,start,status) {
    const end=new Date(Date.parse(start)+3600000).toISOString();
    return (await db.query(`INSERT INTO delivery_schedules(delivery_request_id,batch_id,vehicle_id,scheduled_start,scheduled_end,status,scheduled_by)
      VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`,[requestId,batch,vehicle,start,end,status,users.LOGISTICS])).rows[0].id;
   }
   const batches=[];
   for(const i of [1,2]) batches.push((await db.query(`INSERT INTO delivery_batches(delivery_request_id,batch_number,do_number,weight_kg,packages,requested_date,created_by)
    VALUES($1,$2,$3,1,'[{"unit":"BX","quantity":1,"gross_weight_kg":1}]','2036-01-02',$4) RETURNING id`,[sales.id,i,'DO-BREAK-'+i,users.LOGISTICS])).rows[0].id);
   const first=await booking(sales.id,batches[0],'2036-01-02T02:00Z','PLANNED');
   const second=await booking(sales.id,batches[1],'2036-01-02T04:00Z','IN_PROGRESS');
   const third=await booking(procurement.id,null,'2036-01-02T06:00Z','PLANNED');
   await booking(finished.id,null,'2036-01-02T08:00Z','COMPLETED');
   await booking(sales.id,batches[0],'2036-01-01T06:00Z','CANCELLED');
   const path=`/config/vehicles/${vehicle}/breakdowns`, body={reason:'Tyre damaged'};
   for(const role of ['SALES','MANAGEMENT','ADMIN','DRIVER']) await call(role,'POST',path,body,403);
   await call('LOGISTICS','POST',path,{reason:' '},400);
   const before=await count();
   const saved=await call('LOGISTICS','POST',path,body,201);
   assert.equal(saved.affected_requests,2);
   assert.deepEqual(saved.affected_schedules.map(row=>row.schedule_id),[first,second,third]);
   assert.equal(await count(),before+2);
   const notice=(await feed('SALES')).find(n=>n.amendment_type==='VEHICLE_BREAKDOWN');
   assert.equal(notice.reason,body.reason);
   assert.deepEqual(notice.order_snapshot.affected_schedules.map(s=>s.do_number),['DO-BREAK-1','DO-BREAK-2']);
   assert.equal((await feed('PROCUREMENT')).find(n=>n.amendment_type==='VEHICLE_BREAKDOWN').delivery_request_id,procurement.id);
   assert.ok(!(await feed('OTHER_SALES')).some(n=>n.amendment_type==='VEHICLE_BREAKDOWN'));
   const statuses=(await db.query('SELECT status,vehicle_id FROM delivery_schedules WHERE id=ANY($1::bigint[]) ORDER BY id',[[first,second,third]])).rows;
   assert.deepEqual(statuses.map(s=>s.status),['PLANNED','IN_PROGRESS','PLANNED']);
   assert.ok(statuses.every(s=>s.vehicle_id===vehicle));
   const audits=async()=>Number((await db.query("SELECT count(*) FROM configuration_audit_records WHERE entity_type='vehicle_breakdown'")).rows[0].count);
   assert.equal(await audits(),1);
   await db.query('CREATE TRIGGER reject_notice BEFORE INSERT ON request_amendment_notifications FOR EACH ROW EXECUTE FUNCTION fail_update_notice()');
   await call('LOGISTICS','POST',path,body,500);
   assert.equal(await count(),before+2);
   assert.equal(await audits(),1);
   await db.query('DROP TRIGGER reject_notice ON request_amendment_notifications');
  });
  await t.test('final request decisions notify only their requester; notification failure rolls back the decision and replay does not duplicate',async()=>{
   const r=await create();
   await priority(r);
   await packaging(r,[{unit:'BX',quantity:1,gross_weight_kg:10}]);
   const notices=async role=>(await call(role,'GET','/status-notifications')).filter(n=>n.delivery_request_id===r.id);
   for(let i=0;i<10;i++){
    const view=await detail(r),step=view.steps.find(s=>s.status==='READY');
    if(!step)break;
    const remaining=view.steps.filter(s=>s.is_required&&s.status!=='APPROVED').length;
    const path=`/requests/${r.id}/approvals/${step.id}`;
    if(remaining===1){
     await db.query(`CREATE FUNCTION fail_status_notice() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'Injected status notification failure'; END $$;
      CREATE TRIGGER reject_status_notice BEFORE INSERT ON request_status_notifications
      FOR EACH ROW EXECUTE FUNCTION fail_status_notice()`);
     await call(step.approver_role,'POST',path,{decision:'APPROVED',remarks:'Final review'},500);
     assert.equal((await detail(r)).request.status,'PENDING');
     assert.equal((await notices('SALES')).length,0);
     await db.query('DROP TRIGGER reject_status_notice ON request_status_notifications');
    }
    await call(step.approver_role,'POST',path,{decision:'APPROVED',remarks:'Final review'});
    if(remaining===1){
     await call(step.approver_role,'POST',path,{decision:'APPROVED',remarks:'Replay'},409);
     break;
    }
    assert.equal((await notices('SALES')).length,0);
   }
   const notice=(await notices('SALES'))[0];
   assert.equal(notice.event_type,'REQUEST_APPROVED');
   assert.equal(notice.order_snapshot.so_number,'SO-NOTIFY');
   assert.deepEqual(notice.order_snapshot.po_numbers,['PO-NOTIFY']);
   assert.equal(notice.details.remarks,'Final review');
   for(const role of ['OTHER_SALES','PROCUREMENT','PRODUCT','LOGISTICS','MANAGEMENT','ADMIN'])assert.equal((await notices(role)).length,0);
   await call(null,'GET','/status-notifications',undefined,401);
   await call('DRIVER','GET','/status-notifications',undefined,403);
   await call('OTHER_SALES','GET',`/status-notifications?recipient_id=${users.SALES}`,undefined,400);
   const rejected=await create('PROCUREMENT'),step=(await detail(rejected)).steps.find(s=>s.status==='READY');
   await call(step.approver_role,'POST',`/requests/${rejected.id}/approvals/${step.id}`,{decision:'REJECTED',remarks:'Missing site details'});
   const rows=await call('PROCUREMENT','GET','/status-notifications');
   const rejection=rows.find(n=>n.delivery_request_id===rejected.id);
   assert.equal(rejection.event_type,'REQUEST_REJECTED');
   assert.equal(rejection.details.remarks,'Missing site details');
   await assert.rejects(db.query('DELETE FROM request_status_notifications WHERE id=$1',[notice.id]),/immutable/);
   await assert.rejects(db.query("UPDATE request_status_notifications SET details='{}' WHERE id=$1",[notice.id]),/immutable/);
  });
 } finally {if(server)await new Promise(r=>server.close(r));if(db)await db.end();await pool.end();}
});
