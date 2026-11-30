import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import pg from 'pg';
import pool from '../src/config/db.js';
import {createApp} from '../server.js';
import {hashToken} from '../src/auth.js';
import {png} from './helpers/podEvidence.js';
import {getObject} from '../src/services/podStorage.js';
import {submitCarrierPod} from '../src/services/podSubmission.js';

test('Logistics POD reuses driver uploads, UI, failure handling and atomic submissions',{timeout:120000},async t=>{
 const schema=`df_carrier_${Date.now()}_${randomBytes(3).toString('hex')}`;let db,server;
 try {
  await pool.query(`CREATE SCHEMA ${schema}`);console.log('Carrier POD test schema retained:',schema);
  db=new pg.Pool({...pool.options,password:pool.options.password,options:`-c search_path=${schema}`});
  const dir=new URL('../../database/migrations/',import.meta.url);for(const file of (await readdir(dir)).filter(f=>/^\d{3}_.+\.sql$/.test(f)).sort())await db.query(await readFile(new URL(file,dir),'utf8'));
  const users={},tokens={};for(const role of ['SALES','PROCUREMENT','PRODUCT','LOGISTICS','MANAGEMENT','ADMIN','DRIVER']) {
   users[role]=(await db.query('INSERT INTO app_users(full_name,email,role) VALUES($1,$2,$1) RETURNING id',[role,role+'@carrier.test.invalid'])).rows[0].id;
   tokens[role]=randomBytes(32).toString('hex');await db.query("INSERT INTO api_access_tokens(user_id,token_hash,expires_at) VALUES($1,$2,NOW()+INTERVAL '1 hour')",[users[role],hashToken(tokens[role])]);
  }
  const vehicle=(await db.query("INSERT INTO vehicles(plate_number,vehicle_type,max_load_kg) VALUES('CARRIER-INTERNAL','VAN',1000) RETURNING id")).rows[0].id;
  server=createApp(db).listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const root=`http://127.0.0.1:${server.address().port}`;
  const mp4=Buffer.from('000000206674797069736f6d0000020069736f6d69736f32617663316d703431','hex');let sequence=0;
  async function call(role,method,path,body,expected=200) {
   const res=await fetch(root+'/api'+path,{method,headers:{...(role?{Authorization:`Bearer ${tokens[role]}`} : {}),'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});const data=await res.json();assert.equal(res.status,expected,`${method} ${path}: ${data.error??res.status}`);return data;
  }
  async function fixture({batches=false,mode='OUTSOURCED',kind='COURIER',status='APPROVED'}={}) {
   const n=++sequence,request=(await db.query(`INSERT INTO delivery_requests(requested_by,customer_name,delivery_address,delivery_type,requested_date,status,shipment_weight_kg,so_number,po_numbers,requires_batch_plan,priority_review_required,packages)
    VALUES($1,'Synthetic carrier customer','Synthetic Deliver To','PROJECT','2036-04-01',$2,10,$3,$4,$5,FALSE,'[{"unit":"BX","quantity":2,"gross_weight_kg":5}]') RETURNING *`,[users.SALES,status,'SO-CARRIER-'+n,['PO-CARRIER-A','PO-CARRIER-B'],batches])).rows[0];
   const batchIds=[];if(batches)for(let i=1;i<=2;i++)batchIds.push((await db.query(`INSERT INTO delivery_batches(delivery_request_id,batch_number,do_number,weight_kg,packages,requested_date,created_by)
    VALUES($1,$2,$3,5,'[{"unit":"BX","quantity":1,"gross_weight_kg":5}]','2036-04-01',$4) RETURNING id`,[request.id,i,`DO-CARRIER-${n}-${i}`,users.LOGISTICS])).rows[0].id);
   const schedules=[];for(const batch of batches?batchIds:[null])schedules.push((await db.query(`INSERT INTO delivery_schedules(delivery_request_id,vehicle_id,driver_id,scheduled_start,scheduled_end,scheduled_by,transport_mode,provider_name,external_driver_name,external_driver_phone,batch_id)
    VALUES($1,$2,$3,'2036-04-01T10:00:00+08:00','2036-04-01T12:00:00+08:00',$4,$5,$6,$7,$8,$9) RETURNING *`,[request.id,mode==='INTERNAL'?vehicle:null,mode==='INTERNAL'?users.DRIVER:null,users.LOGISTICS,mode,mode==='OUTSOURCED'?'Synthetic carrier':null,kind==='DRIVER'?'Synthetic external driver':null,kind==='DRIVER'?'+60198765432':null,batch])).rows[0]);
   return {request,schedules,s:schedules[0],batchIds};
  }
  const path=s=>`/schedules/${s.id}/carrier-pod`;
  async function upload(s,{role='LOGISTICS',bytes=png,expected=201}={}) {
   const res=await fetch(root+'/api'+path(s)+'/media',{method:'POST',headers:{...(role?{Authorization:`Bearer ${tokens[role]}`} : {}),'Content-Type':'application/octet-stream'},body:bytes});const data=await res.json();assert.equal(res.status,expected,data.error??res.status);return data;
  }
  const listing=s=>call('LOGISTICS','GET',path(s));
  const complete=(s,body={outcome:'COMPLETED'},expected=200)=>call('LOGISTICS','POST',path(s)+'/submit',body,expected);
  const state=async s=>(await db.query('SELECT status FROM delivery_schedules WHERE id=$1',[s.id])).rows[0].status;
  await t.test('staff identity is checked in routes and transaction; only Logistics has this additional path',async()=>{
   const f=await fixture();for(const role of [null,'SALES','PROCUREMENT','PRODUCT','MANAGEMENT','ADMIN','DRIVER']){
    await upload(f.s,{role,expected:role?403:401});await call(role,'GET',path(f.s)+'/form',undefined,role?403:401);await call(role,'POST',path(f.s)+'/submit',{outcome:'COMPLETED'},role?403:401);
   }
   await assert.rejects(submitCarrierPod(db,{id:users.SALES,role:'LOGISTICS'},f.s.id,{outcome:'CANCELLED',failure_reason_id:1}),e=>e.status===403);
   await db.query('UPDATE app_users SET is_active=FALSE WHERE id=$1',[users.LOGISTICS]);await upload(f.s,{expected:401});await db.query('UPDATE app_users SET is_active=TRUE WHERE id=$1',[users.LOGISTICS]);
   await call('LOGISTICS','POST',path(f.s)+'/files',{},404);await call('LOGISTICS','POST',path(f.s)+'/complete',{},404);
  });
  await t.test('same rendered driver fields, MP4/camera/remove controls and shared client are used; customer HTML is escaped',async()=>{
   const f=await fixture({mode:'INTERNAL'});await db.query("UPDATE delivery_requests SET customer_name='<img src=x onerror=alert(1)>' WHERE id=$1",[f.request.id]);
   const page=await call('LOGISTICS','GET',path(f.s)+'/form');assert.match(page.markup,/Record a video/);assert.match(page.markup,/video\/mp4/);assert.match(page.markup,/capture="environment"/);assert.match(page.markup,/Cannot complete/);assert.match(page.markup,/Received by/);assert.match(page.markup,/&lt;img/);assert.ok(!page.markup.includes('<img src=x'));assert.ok(!page.markup.includes('<script'));assert.equal(page.config.serviceWorker,false);assert.equal(page.config.SESSION_MODE,true);assert.equal(page.config.PATH,'/api'+path(f.s));assert.deepEqual(page.config.AUTH_HEADERS,{});assert.ok(!JSON.stringify(page).includes(tokens.LOGISTICS));
  });
  await t.test('shared JPEG/PNG/MP4 signature validation rejects PDFs, unsupported and oversized bytes',async()=>{
   const f=await fixture();await upload(f.s,{bytes:Buffer.from('%PDF-1.7\n%%EOF'),expected:415});await upload(f.s,{bytes:Buffer.from('<svg/>'),expected:415});
   const largePhoto=Buffer.alloc(10*1024*1024+1);png.copy(largePhoto);await upload(f.s,{bytes:largePhoto,expected:413});
   const largeVideo=Buffer.alloc(50*1024*1024+1);mp4.copy(largeVideo);await upload(f.s,{bytes:largeVideo,expected:413});
   assert.equal((await listing(f.s)).media.length,0);
  });
  await t.test('uploads leave status unchanged; actor is recorded; staff and driver share per-attempt 5-photo/2-video limits',async()=>{
   const f=await fixture({mode:'INTERNAL'}),photo=await upload(f.s),video=await upload(f.s,{bytes:mp4});assert.equal(photo.uploaded_by,users.LOGISTICS);assert.equal(video.media_kind,'VIDEO');assert.equal(await state(f.s),'PLANNED');
   const stored=(await db.query('SELECT * FROM pod_photos WHERE id=$1',[video.id])).rows[0];assert.deepEqual(await getObject(stored.storage_ref),mp4);
   const res=await fetch(root+'/api'+path(f.s)+'/media/'+video.id,{headers:{Authorization:`Bearer ${tokens.LOGISTICS}`}});assert.equal(res.status,200);assert.equal(res.headers.get('content-type'),'video/mp4');assert.deepEqual(Buffer.from(await res.arrayBuffer()),mp4);
   await upload(f.s,{bytes:mp4});await upload(f.s,{bytes:mp4,expected:409});
   const link=await call('LOGISTICS','POST',`/schedules/${f.s.id}/pod-link`,{},201),secret=link.url.split('/').at(-1);await call(null,'GET',`/pod/${secret}`);
   for(let i=0;i<4;i++){const r=await fetch(root+`/api/pod/${secret}/photos`,{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:png});assert.equal(r.status,201)}
   await upload(f.s,{expected:409});assert.equal((await listing(f.s)).media.length,7);assert.equal((await db.query('SELECT count(*)::int n FROM completion_notifications WHERE delivery_request_id=$1',[f.request.id])).rows[0].n,0);
  });
  await t.test('a mistaken pending file may be removed, foreign and submitted evidence cannot be removed',async()=>{
   const f=await fixture(),other=await fixture(),file=await upload(f.s);await call('LOGISTICS','DELETE',path(other.s)+'/media/'+file.id,undefined,404);
   await call('LOGISTICS','DELETE',path(f.s)+'/media/'+file.id);assert.equal((await listing(f.s)).media.length,0);await complete(f.s,undefined,422);
   const final=await upload(f.s);await complete(f.s);await call('LOGISTICS','DELETE',path(f.s)+'/media/'+final.id,undefined,409);await upload(f.s,{expected:409});
  });
  await t.test('completion needs a same-attempt photo, rejects video-only and client identity spoofing, accepts optional recipient/GPS',async()=>{
   const f=await fixture(),other=await fixture();await upload(other.s);await complete(f.s,undefined,422);await upload(f.s,{bytes:mp4});await complete(f.s,undefined,422);
   await upload(f.s);await complete(f.s,{outcome:'COMPLETED',driver_id:users.DRIVER},400);await complete(f.s,{outcome:'COMPLETED',recipient_name:false},400);await complete(f.s,{outcome:'COMPLETED',latitude:3},400);
   const result=await complete(f.s,{outcome:'COMPLETED',recipient_name:'Synthetic receiver',latitude:3.123456,longitude:101.123456,gps_accuracy_m:12.34});
   const pod=(await db.query('SELECT * FROM pod_submissions WHERE id=$1',[result.submission_id])).rows[0];assert.equal(pod.driver_id,null);assert.equal(pod.recipient_name,'Synthetic receiver');assert.equal(pod.latitude,'3.123456');assert.deepEqual(pod.order_snapshot.po_numbers,['PO-CARRIER-A','PO-CARRIER-B']);
   const actor=(await db.query('SELECT * FROM carrier_pod_confirmations WHERE schedule_id=$1',[f.s.id])).rows[0];assert.equal(actor.confirmed_by,users.LOGISTICS);assert.equal(actor.remarks,null);assert.ok(actor.confirmed_at);
   assert.ok((await listing(f.s)).media.every(m=>m.pod_submission_id===result.submission_id));
   const detail=await call('SALES','GET',`/requests/${f.request.id}`);assert.equal(detail.pods[0].confirmed_by,users.LOGISTICS);
   await db.query('UPDATE carrier_pod_confirmations SET remarks=remarks WHERE schedule_id=$1',[f.s.id]).then(()=>assert.fail('immutable record accepted update'),e=>assert.match(e.message,/immutable/));
  });
  await t.test('failed attempt uses the same active reasons/required remarks and does not require a success photo',async()=>{
   const f=await fixture();const reason=(await db.query("INSERT INTO delivery_failure_reasons(code,label,requires_remarks,sort_order) VALUES('STAFF_TEST','Synthetic other',TRUE,99) RETURNING id")).rows[0];
   await complete(f.s,{outcome:'CANCELLED'},400);await complete(f.s,{outcome:'CANCELLED',failure_reason_id:reason.id},400);
   const result=await complete(f.s,{outcome:'CANCELLED',failure_reason_id:reason.id,notes:'Customer site closed'});assert.equal(result.schedule_status,'CANCELLED');assert.equal((await db.query('SELECT count(*)::int n FROM pod_failure_records WHERE pod_submission_id=$1',[result.submission_id])).rows[0].n,1);assert.equal((await db.query('SELECT count(*)::int n FROM completion_notifications WHERE delivery_request_id=$1',[f.request.id])).rows[0].n,0);
   assert.equal((await db.query('SELECT remarks FROM carrier_pod_confirmations WHERE schedule_id=$1',[f.s.id])).rows[0].remarks,'Customer site closed');await complete(f.s,{outcome:'CANCELLED',failure_reason_id:reason.id},409);
   for(const role of ['SALES','LOGISTICS']){
    const rows=await call(role,'GET','/status-notifications');
    const notices=rows.filter(n=>n.delivery_request_id===f.request.id);
    assert.equal(notices.length,1);
    assert.equal(notices[0].event_type,'DELIVERY_FAILED');
    assert.equal(notices[0].details.failure_reason,'Synthetic other');
    assert.equal(notices[0].details.remarks,'Customer site closed');
    assert.deepEqual(notices[0].order_snapshot.po_numbers,['PO-CARRIER-A','PO-CARRIER-B']);
   }
   for(const role of ['PROCUREMENT','MANAGEMENT','ADMIN'])assert.ok(!(await call(role,'GET','/status-notifications')).some(n=>n.delivery_request_id===f.request.id));
  });
  await t.test('failed-attempt notice failure rolls back the POD and schedule closure',async()=>{
   const f=await fixture(),reason=(await db.query("SELECT id FROM delivery_failure_reasons WHERE is_active AND NOT requires_remarks LIMIT 1")).rows[0];
   await db.query(`CREATE FUNCTION reject_failure_status() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'Injected failure notice error'; END $$;
    CREATE TRIGGER reject_failure_status BEFORE INSERT ON request_status_notifications
    FOR EACH ROW EXECUTE FUNCTION reject_failure_status()`);
   await complete(f.s,{outcome:'CANCELLED',failure_reason_id:reason.id},500);
   assert.equal((await db.query('SELECT status FROM delivery_schedules WHERE id=$1',[f.s.id])).rows[0].status,'PLANNED');
   assert.equal((await db.query('SELECT count(*) n FROM pod_submissions WHERE schedule_id=$1',[f.s.id])).rows[0].n,'0');
   await db.query('DROP TRIGGER reject_failure_status ON request_status_notifications');
  });
  await t.test('internal and outsourced approved attempts work without driver impersonation; pending approvals cannot be bypassed',async()=>{
   for(const mode of ['INTERNAL','OUTSOURCED']){const f=await fixture({mode});await upload(f.s);await complete(f.s);assert.equal(await state(f.s),'COMPLETED');assert.equal((await db.query('SELECT driver_id FROM pod_submissions WHERE schedule_id=$1',[f.s.id])).rows[0].driver_id,null)}
   const f=await fixture({status:'PENDING'});await upload(f.s,{expected:409});await complete(f.s,undefined,409);
  });
  await t.test('staff and WhatsApp driver submissions compete in one transaction and produce one POD and notification',async()=>{
   for(const againstDriver of [false,true]){const f=await fixture({kind:'DRIVER'});await upload(f.s);const link=await call('LOGISTICS','POST',`/schedules/${f.s.id}/pod-link`,{},201),secret=link.url.split('/').at(-1);
    const send=url=>fetch(root+'/api'+url,{method:'POST',headers:{...(url===path(f.s)+'/submit'?{Authorization:`Bearer ${tokens.LOGISTICS}`} : {}),'Content-Type':'application/json'},body:JSON.stringify({outcome:'COMPLETED'})});
    const results=await Promise.all([send(path(f.s)+'/submit'),send(againstDriver?`/pod/${secret}/submit`:path(f.s)+'/submit')]);assert.equal(results.filter(r=>r.status===200).length,1);assert.ok(results.every(r=>[200,404,409].includes(r.status)));assert.equal((await db.query('SELECT count(*)::int n FROM pod_submissions WHERE schedule_id=$1',[f.s.id])).rows[0].n,1);assert.equal((await db.query('SELECT count(*)::int n FROM completion_notifications WHERE delivery_request_id=$1',[f.request.id])).rows[0].n,1);
   }
  });
  await t.test('split DO completion remains partial until all batches complete',async()=>{
   const f=await fixture({batches:true});for(let i=0;i<2;i++){await upload(f.schedules[i]);const done=await complete(f.schedules[i]);assert.equal(done.order_snapshot.do_number,`DO-CARRIER-${sequence}-${i+1}`);const detail=await call('SALES','GET',`/requests/${f.request.id}`);assert.equal(detail.fulfilment_status,i?'COMPLETED':'PARTIALLY_COMPLETED')}
  });
  await t.test('staff upload/delete audit failures roll back the metadata and preserve referenced bytes',async()=>{
   const f=await fixture();await db.query("CREATE FUNCTION reject_staff_media_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.entity_type IN ('logistics_pod_media_upload','logistics_pod_media_remove') THEN RAISE EXCEPTION 'synthetic failure'; END IF; RETURN NEW; END $$");await db.query('CREATE TRIGGER reject_staff_media_audit BEFORE INSERT ON configuration_audit_records FOR EACH ROW EXECUTE FUNCTION reject_staff_media_audit()');
   await upload(f.s,{expected:500});assert.equal((await listing(f.s)).media.length,0);await db.query('DROP TRIGGER reject_staff_media_audit ON configuration_audit_records');const file=await upload(f.s);await db.query('CREATE TRIGGER reject_staff_media_audit BEFORE INSERT ON configuration_audit_records FOR EACH ROW EXECUTE FUNCTION reject_staff_media_audit()');await call('LOGISTICS','DELETE',path(f.s)+'/media/'+file.id,undefined,500);assert.equal((await listing(f.s)).media.length,1);const row=(await db.query('SELECT storage_ref FROM pod_photos WHERE id=$1',[file.id])).rows[0];assert.deepEqual(await getObject(row.storage_ref),png);await db.query('DROP TRIGGER reject_staff_media_audit ON configuration_audit_records');
  });
  await t.test('audit/notification failures roll back POD, binding, schedule and link revocation',async()=>{
   for(const type of ['audit','notice']){const f=await fixture({kind:'DRIVER'});await upload(f.s);const link=await call('LOGISTICS','POST',`/schedules/${f.s.id}/pod-link`,{},201),secret=link.url.split('/').at(-1);
    const table=type==='audit'?'configuration_audit_records':'completion_notifications';await db.query(`CREATE FUNCTION fail_pod_${type}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN ${type==='audit'?"IF NEW.entity_type='carrier_pod_confirmation' THEN RAISE EXCEPTION 'synthetic failure'; END IF;":"RAISE EXCEPTION 'synthetic failure';"} RETURN NEW; END $$`);await db.query(`CREATE TRIGGER fail_pod_${type} BEFORE INSERT ON ${table} FOR EACH ROW EXECUTE FUNCTION fail_pod_${type}()`);
    await complete(f.s,undefined,500);assert.equal(await state(f.s),'PLANNED');assert.ok((await listing(f.s)).media.every(m=>m.pod_submission_id===null));assert.equal((await db.query('SELECT count(*)::int n FROM pod_submissions WHERE schedule_id=$1',[f.s.id])).rows[0].n,0);await call(null,'GET',`/pod/${secret}`);await db.query(`DROP TRIGGER fail_pod_${type} ON ${table}`);
   }
  });
 } finally {if(server){server.closeAllConnections?.();await new Promise(r=>server.close(r));}if(db)await db.end();await pool.end();}
});
