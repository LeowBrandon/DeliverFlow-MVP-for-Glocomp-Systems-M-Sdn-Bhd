import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import pg from 'pg';
import pool from '../src/config/db.js';
import {createApp} from '../server.js';
import {hashToken} from '../src/auth.js';

test('Delivery records: same-attempt filters, ownership, MYT dates, history and pagination',{timeout:90000},async t=>{
 const schema=`df_records_${Date.now()}_${randomBytes(3).toString('hex')}`;let db,server;
 try{
  await pool.query(`CREATE SCHEMA ${schema}`);console.log('Delivery records test schema retained:',schema);
  db=new pg.Pool({...pool.options,password:pool.options.password,options:`-c search_path=${schema}`});
  const dir=new URL('../../database/migrations/',import.meta.url);for(const file of (await readdir(dir)).filter(f=>/^\d{3}_.+\.sql$/.test(f)).sort())await db.query(await readFile(new URL(file,dir),'utf8'));
  const users={},tokens={};for(const key of ['SALES','OTHER_SALES','PROCUREMENT','PRODUCT','LOGISTICS','MANAGEMENT','ADMIN','DRIVER','OTHER_DRIVER']){
   const role=key.replace('OTHER_','');users[key]=(await db.query('INSERT INTO app_users(full_name,email,role) VALUES($1,$2,$3) RETURNING id',[key==='DRIVER'?'Synthetic Alice':key==='OTHER_DRIVER'?'Synthetic Bob':key,key+'@records.test.invalid',role])).rows[0].id;
   tokens[key]=randomBytes(32).toString('hex');await db.query("INSERT INTO api_access_tokens(user_id,token_hash,expires_at) VALUES($1,$2,NOW()+INTERVAL '1 hour')",[users[key],hashToken(tokens[key])]);
  }
  const vehicle=(await db.query("INSERT INTO vehicles(plate_number,vehicle_type,max_load_kg) VALUES('RECORDS-VAN-A','VAN',1000) RETURNING id")).rows[0].id;
  const vehicleB=(await db.query("INSERT INTO vehicles(plate_number,vehicle_type,max_load_kg) VALUES('RECORDS-VAN-B','VAN',1000) RETURNING id")).rows[0].id;
  let serial=0;
  async function request({owner='SALES',zone='South',status='APPROVED',type='NORMAL',date='2038-05-01',name}={}){
   const n=++serial;return (await db.query(`INSERT INTO delivery_requests(requested_by,customer_name,delivery_address,delivery_type,requested_date,status,delivery_zone,so_number,po_numbers,pricing_snapshot,preferred_run)
     VALUES($1,$2,'Synthetic destination',$3::text,$4,$5,$6,$7,$8,'{"PRIVATE_COST":"NEVER_EXPORT"}',CASE WHEN $3::text='NORMAL' THEN 'MORNING' ELSE NULL END) RETURNING *`,[users[owner],name??'Synthetic customer '+n,type,date,status,zone,'SO-REC-'+n,['PO-A-'+n,'PO-B-'+n]])).rows[0];
  }
  async function batch(r,number,doNumber){return (await db.query(`INSERT INTO delivery_batches(delivery_request_id,batch_number,do_number,weight_kg,packages,requested_date,created_by)
    VALUES($1,$2,$3,1,'[{"unit":"BX","quantity":1,"gross_weight_kg":1}]','2038-05-06',$4) RETURNING *`,[r.id,number,doNumber,users.LOGISTICS])).rows[0];}
  async function schedule(r,{b=null,status='PLANNED',start='2038-05-02T10:00:00+08:00',external=false,bob=false}={}){return (await db.query(`INSERT INTO delivery_schedules(delivery_request_id,batch_id,status,scheduled_start,scheduled_end,transport_mode,vehicle_id,driver_id,provider_name,external_driver_name,external_driver_phone)
    VALUES($1,$2,$3,$4,$4::timestamptz+INTERVAL '1 hour',$5,$6,$7,$8,$9,$10) RETURNING *`,[r.id,b?.id??null,status,start,external?'OUTSOURCED':'INTERNAL',external?null:bob?vehicleB:vehicle,external?null:bob?users.OTHER_DRIVER:users.DRIVER,external?'Synthetic Carrier':null,external?'External Synthetic Driver':null,external?'+60123456789':null])).rows[0];}
  async function pod(s,outcome,at,snapshot){return (await db.query('INSERT INTO pod_submissions(schedule_id,outcome,submitted_at,order_snapshot) VALUES($1,$2,$3,$4) RETURNING *',[s.id,outcome,at,JSON.stringify(snapshot)])).rows[0];}
  const split=await request(),a=await batch(split,1,'DO-CURRENT-A'),b=await batch(split,2,'DO-CURRENT-B'),c=await batch(split,3,'DO-UNPLANNED-C');
  const completed=await schedule(split,{b:a,status:'COMPLETED'});await pod(completed,'COMPLETED','2038-05-03T16:00:00Z',{request_id:split.id,so_number:'SO-SAVED',po_numbers:['PO-SAVED-A','PO-SAVED-B','PO/"SPECIAL\\X'],do_number:'DO-SAVED-A'});
  const failed=await schedule(split,{b,status:'CANCELLED',start:'2038-05-03T10:00:00+08:00',external:true});await pod(failed,'CANCELLED','2038-05-03T15:59:59.999Z',{request_id:split.id,so_number:split.so_number,po_number:'PO-LEGACY-SAVED',do_number:'DO-FAILED-B'});
  const retry=await schedule(split,{b,start:'2038-05-05T10:00:00+08:00',bob:true});
  const unplanned=await request({zone:'North',status:'PENDING'}),hidden=await request({owner:'OTHER_SALES',zone:'SECRET-ZONE',name:'HIDDEN OWNER CUSTOMER'});await schedule(hidden,{status:'COMPLETED'});
  const procurement=await request({owner:'PROCUREMENT',zone:'Procurement-Zone'});await schedule(procurement,{status:'COMPLETED'});
  const product=await request({owner:'PRODUCT',zone:'Product-Zone'});
  const whole=await request({type:'PROJECT',date:'2038-05-10'}),wholeSchedule=await schedule(whole,{status:'COMPLETED'});
  const released=await request({date:'2038-05-10'});await schedule(released,{status:'CANCELLED'});
  const largeId='9007199254740993';await db.query(`INSERT INTO delivery_requests(id,requested_by,customer_name,delivery_address,delivery_type,requested_date,status,so_number,preferred_run)
    OVERRIDING SYSTEM VALUE VALUES($1,$2,'Large ID fixture','Synthetic','NORMAL','2038-05-01','PENDING','SO-LARGE','MORNING')`,[largeId,users.SALES]);
  server=createApp(db).listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const root=`http://127.0.0.1:${server.address().port}/api/delivery-records`;
  async function call(role='LOGISTICS',query={},expected=200,raw){const res=await fetch(root+'?'+(raw??new URLSearchParams(query)),{headers:role?{Authorization:`Bearer ${tokens[role]}`} : {}}),data=await res.json();assert.equal(res.status,expected,data.error??res.status);return data;}
  const keys=data=>data.rows.map(r=>r.record_key);
  await t.test('requesters see only their own entries and facets, staff see all, and resource filters stay operational',async()=>{
   await call(null,{},401);await call('DRIVER',{},403);
   for(const role of ['SALES','PROCUREMENT','PRODUCT']){const data=await call(role);const own=role==='SALES'?[split.id,unplanned.id,whole.id,released.id,largeId]:role==='PROCUREMENT'?[procurement.id]:[product.id];assert.ok(data.rows.every(r=>own.includes(r.request_id)));assert.ok(!JSON.stringify(data).includes('HIDDEN OWNER CUSTOMER'));assert.ok(!data.zones.includes('SECRET-ZONE'));for(const row of data.rows)for(const field of ['driver_id','vehicle_id','driver_name','plate_number','provider_name'])assert.equal(Object.hasOwn(row,field),false);for(const field of ['driver','vehicle','provider'])await call(role,{[field]:'Synthetic'},403);}
   for(const role of ['LOGISTICS','MANAGEMENT','ADMIN'])assert.ok((await call(role)).rows.some(r=>r.request_id===hidden.id));
   assert.equal((await call('SALES',{q:'HIDDEN OWNER CUSTOMER'})).total_records,'0');
   const encoded=JSON.stringify(await call('LOGISTICS'));for(const value of ['PRIVATE_COST','NEVER_EXPORT','+60123456789','token_hash','storage_ref'])assert.ok(!encoded.includes(value));
  });
  await t.test('each split attempt, failed/retry history, unscheduled DO and unplanned request has one distinct row',async()=>{
   const data=await call('SALES'),rows=data.rows.filter(r=>r.request_id===split.id);assert.equal(rows.length,4);assert.equal(new Set(keys(data)).size,data.rows.length);assert.ok(rows.every(r=>r.request_progress==='PARTIALLY_COMPLETED'));
   assert.equal(rows.find(r=>r.schedule_id===failed.id).pod_status,'FAILED');assert.equal(rows.find(r=>r.schedule_id===retry.id).pod_status,'NOT_SUBMITTED');const empty=rows.find(r=>r.batch_id===c.id);assert.equal(empty.schedule_id,null);assert.equal(empty.schedule_status,'NOT_SCHEDULED');assert.equal(empty.transport_mode,null);
   assert.equal(data.rows.find(r=>r.request_id===unplanned.id).request_progress,'NOT_SCHEDULED');assert.equal(data.rows.find(r=>r.request_id===whole.id).request_progress,'COMPLETED');assert.equal(data.rows.find(r=>r.request_id===released.id).pod_status,'NOT_SUBMITTED');
  });
  await t.test('all conditions match one attempt rather than mixing a DO, driver, vehicle or POD from different deliveries',async()=>{
   const match=await call('LOGISTICS',{q:'DO-SAVED-A',driver:'Alice',vehicle:'VAN-A',transport_mode:'INTERNAL',progress:'PARTIALLY_COMPLETED',pod_status:'COMPLETED',zone:'South',approval_status:'APPROVED',delivery_type:'NORMAL'});assert.deepEqual(match.rows.map(r=>r.schedule_id),[completed.id]);
   for(const patch of [{driver:'Bob'},{vehicle:'VAN-B'},{transport_mode:'OUTSOURCED'},{pod_status:'FAILED'},{date_type:'SCHEDULED',from:'2038-05-05',to:'2038-05-05'}])assert.equal((await call('LOGISTICS',{q:'DO-SAVED-A',...patch})).total_records,'0');
   const outsourced=await call('LOGISTICS',{q:'DO-FAILED-B',provider:'synthetic carrier',pod_status:'FAILED',transport_mode:'OUTSOURCED'});assert.deepEqual(outsourced.rows.map(r=>r.schedule_id),[failed.id]);
   const requestProgress=await call('SALES',{progress:'COMPLETED'});assert.deepEqual(requestProgress.rows.map(r=>r.schedule_id),[wholeSchedule.id]);
  });
  await t.test('requested, scheduled-start and POD date ranges are distinct and inclusive in Malaysia time',async()=>{
   const requested=await call('SALES',{q:'DO-SAVED-A',date_type:'REQUESTED',from:'2038-05-01',to:'2038-05-01'});assert.equal(requested.rows.length,1);
   assert.equal((await call('SALES',{q:'DO-SAVED-A',date_type:'SCHEDULED',from:'2038-05-01',to:'2038-05-01'})).total_records,'0');assert.equal((await call('SALES',{q:'DO-SAVED-A',date_type:'SCHEDULED',from:'2038-05-02',to:'2038-05-02'})).total_records,'1');
   const justBefore=await call('SALES',{date_type:'POD',from:'2038-05-03',to:'2038-05-03'});assert.deepEqual(justBefore.rows.map(r=>r.schedule_id),[failed.id]);const midnight=await call('SALES',{date_type:'POD',from:'2038-05-04',to:'2038-05-04'});assert.deepEqual(midnight.rows.map(r=>r.schedule_id),[completed.id]);
   assert.equal((await call('SALES',{date_type:'POD',from:'2038-05-03',to:'2038-05-04'})).total_records,'2');assert.equal((await call('SALES',{date_type:'POD',to:'2038-05-03'})).total_records,'1');assert.equal((await call('SALES',{date_type:'POD',from:'2038-05-04'})).total_records,'1');
   assert.equal((await call('SALES',{q:'DO-UNPLANNED-C',date_type:'SCHEDULED',from:'2038-05-01'})).total_records,'0');
  });
  await t.test('completed POD uses saved SO/all POs/DO, including legacy scalar snapshots, without reading another batch reference',async()=>{
   const old=await call('SALES',{q:'PO-SAVED-B'});assert.deepEqual(old.rows.map(r=>r.schedule_id),[completed.id]);assert.deepEqual(old.rows[0].po_numbers,['PO-SAVED-A','PO-SAVED-B','PO/"SPECIAL\\X']);assert.equal((await call('SALES',{q:'PO/"SPECIAL\\X'})).total_records,'1');assert.equal(old.rows[0].so_number,'SO-SAVED');assert.equal(old.rows[0].do_number,'DO-SAVED-A');
   assert.equal((await call('SALES',{q:'DO-CURRENT-A'})).total_records,'0');const legacy=await call('SALES',{q:'PO-LEGACY-SAVED'});assert.deepEqual(legacy.rows[0].po_numbers,['PO-LEGACY-SAVED']);
   assert.equal((await call('SALES',{q:'DF-'+largeId})).rows[0].request_id,largeId);
   // Legacy completed schedules without a POD remain explicitly "no POD submitted".
   const legacyNoPod=await call('PROCUREMENT',{pod_status:'NOT_SUBMITTED',progress:'COMPLETED'});assert.equal(legacyNoPod.rows.length,1);assert.equal(legacyNoPod.rows[0].pod_submitted_at,null);
   const partial=await request({name:'Partial snapshot fixture'}),attempt=await schedule(partial,{status:'COMPLETED'});await pod(attempt,'COMPLETED','2038-05-07T01:00:00Z',{});const missing=(await call('SALES',{q:'Partial snapshot fixture'})).rows[0];assert.equal(missing.has_order_snapshot,true);assert.equal(missing.so_number,null);assert.deepEqual(missing.po_numbers,[]);assert.equal(missing.do_number,null);
  });
  await t.test('keyset pagination has stable distinct entries, exact bigint IDs and scoped totals',async()=>{
   const full=await call('SALES'),collected=[];let after;for(let i=0;i<20;i++){const page=await call('SALES',{limit:'2',...(after?{after}:{})});assert.equal(page.total_records,full.total_records);collected.push(...keys(page));if(!page.next_after)break;const decoded=JSON.parse(Buffer.from(page.next_after,'base64url').toString());assert.equal(typeof decoded[0],'string');assert.equal(typeof decoded[2],'string');after=page.next_after;}
   assert.deepEqual(collected,keys(full));assert.equal(new Set(collected).size,collected.length);assert.equal(full.rows[0].request_id,largeId);assert.equal(full.rows[0].record_key,'0:'+largeId);
   const foreignCursor=(await call('OTHER_SALES',{limit:'1'})).next_after;if(foreignCursor)assert.ok((await call('SALES',{after:foreignCursor})).rows.every(r=>r.request_id!==hidden.id));
  });
  await t.test('unknown/forged fields, duplicate parameters, bad dates/enums/cursors and SQL-looking strings fail safely',async()=>{
   for(const query of [{role:'ADMIN'},{requested_by:users.OTHER_SALES},{date_type:'ACTUAL_ARRIVAL'},{from:'2038-02-30'},{from:'2038-05-05',to:'2038-05-01'},{pod_status:'VERIFIED'},{progress:'FULL'},{limit:'0'},{limit:'101'},{limit:'1e2'},{after:'not-json'},{after:Buffer.from('[1,2,3]').toString('base64url')}])await call('SALES',query,400);
   await call('SALES',{},400,'q=one&q=two');await call('SALES',{},400,'from=2038-01-01&from=2038-01-02');assert.equal((await call('SALES',{q:"' OR 1=1 --"})).total_records,'0');
   await db.query('UPDATE app_users SET is_active=FALSE WHERE id=$1',[users.SALES]);await call('SALES',{},401);
  });
 }finally{if(server){server.closeAllConnections?.();await new Promise(r=>server.close(r));}if(db)await db.end();await pool.end();}
});
