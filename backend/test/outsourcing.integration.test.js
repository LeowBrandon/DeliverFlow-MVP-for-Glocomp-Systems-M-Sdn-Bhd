import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir,mkdir,writeFile} from 'node:fs/promises';
import {randomBytes} from 'node:crypto';
import pg from 'pg';
import ExcelJS from 'exceljs';
import pool from '../src/config/db.js';
import {createApp} from '../server.js';
import {hashToken} from '../src/auth.js';
import {allocationInput} from '../src/services/allocations.js';
import {managementReport} from '../src/services/managementReport.js';
import {notifyOverdueDeliveries} from '../src/services/overdueNotifications.js';

test('outsourcing: Malaysia schedule cohort, batches, cancellation, reasons and protected PDF/XLSX exports',{timeout:90000},async t=>{
 const schema=`df_demo_${Date.now()}_${randomBytes(4).toString('hex')}`;let db,server;
 try {
  await pool.query(`CREATE SCHEMA ${schema}`);console.log('Outsourcing test schema retained:',schema);
  db=new pg.Pool({...pool.options,password:pool.options.password,options:`-c search_path=${schema}`});
  const dir=new URL('../../database/migrations/',import.meta.url);
  for(const file of (await readdir(dir)).filter(f=>/^\d{3}_.*\.sql$/.test(f)).sort())await db.query(await readFile(new URL(file,dir),'utf8'));
  const users={},tokens={};
  for(const role of ['SALES','PROCUREMENT','PRODUCT','LOGISTICS','MANAGEMENT','ADMIN','DRIVER']) {
   users[role]=(await db.query('INSERT INTO app_users(full_name,email,role) VALUES($1,$2,$1) RETURNING id',[role,role+'@outsource.test'])).rows[0].id;
   tokens[role]=randomBytes(32).toString('hex');await db.query("INSERT INTO api_access_tokens(user_id,token_hash,expires_at) VALUES($1,$2,NOW()+INTERVAL '1 hour')",[users[role],hashToken(tokens[role])]);
  }
  const request=(await db.query(`INSERT INTO delivery_requests(requested_by,customer_name,delivery_address,delivery_type,requested_date,status,shipment_weight_kg,so_number,po_number,destination_region,delivery_zone)
   VALUES($1,$2,'中文地址, Johor','PROJECT','2035-01-01','APPROVED',4,'SO-UAT-REPORT','PO-UAT-REPORT','Johor','South') RETURNING id`,[users.SALES,'=HYPERLINK("https://example.invalid","客户")'])).rows[0];
  const workflow=(await db.query("INSERT INTO approval_workflows(name,priority,is_active) VALUES('Report fixture',1,TRUE) RETURNING id")).rows[0];
  const approval=(await db.query("INSERT INTO delivery_approval_instances(delivery_request_id,source_workflow_id,workflow_name_snapshot,conditions_snapshot,request_snapshot) VALUES($1,$2,'Report fixture','{}','{}') RETURNING id",[request.id,workflow.id])).rows[0];
  const vehicle=(await db.query("INSERT INTO vehicles(plate_number,vehicle_type,max_load_kg) VALUES('REPORT-UAT','VAN',1000) RETURNING id")).rows[0];
  const batchIds=[];
  for(let i=1;i<=4;i++)batchIds.push((await db.query(`INSERT INTO delivery_batches(delivery_request_id,batch_number,do_number,weight_kg,packages,requested_date,created_by) VALUES($1,$2,$3,1,'[{"unit":"BX","quantity":1,"gross_weight_kg":1}]','2035-02-01',$4) RETURNING id`,[request.id,i,'DO-REPORT-'+i,users.LOGISTICS])).rows[0].id);
  const notes='No own vehicle available. 中文备注 '+ 'Detailed evidence. '.repeat(40);
  async function schedule(batch,date,mode,status,kind,reason,req=request.id) {
   const s=(await db.query(`INSERT INTO delivery_schedules(delivery_request_id,batch_id,vehicle_id,scheduled_start,scheduled_end,status,scheduled_by,transport_mode,provider_name)
    VALUES($1,$2,$3,$4,$4::timestamptz+INTERVAL '1 hour',$5,$6,$7,$8) RETURNING id`,[req,batch,mode==='INTERNAL'?vehicle.id:null,date,status,users.LOGISTICS,mode,mode==='OUTSOURCED'?'测试运输':null])).rows[0];
   if(mode==='OUTSOURCED'&&kind)await db.query(`INSERT INTO logistics_allocations(delivery_request_id,batch_id,approval_instance_id,status,schedule_id,details,updated_by)
    VALUES($1,$2,$3,'CONFIRMED',$4,$5,$6)`,[req,batch,approval.id,s.id,JSON.stringify({external_kind:kind,outsourcing_reason_category:reason,outsourcing_reason:notes,external_driver_phone:'+60199999999'}),users.LOGISTICS]);
   return s;
  }
  const internal=await schedule(batchIds[0],'2035-02-01T00:00:00+08:00','INTERNAL','PLANNED');
  const active=await schedule(batchIds[1],'2035-02-01T10:00:00+08:00','OUTSOURCED','PLANNED','DRIVER','VEHICLE_UNAVAILABLE');
  await schedule(batchIds[1],'2035-02-01T09:00:00+08:00','OUTSOURCED','CANCELLED','DRIVER','DRIVER_UNAVAILABLE');
  await schedule(batchIds[2],'2035-02-02T10:00:00+08:00','OUTSOURCED','COMPLETED','COURIER','OTHER');
  await schedule(batchIds[3],'2035-02-02T23:59:59+08:00','OUTSOURCED','PLANNED');
  await schedule(null,'2035-01-31T23:59:59+08:00','INTERNAL','CANCELLED');
  await schedule(null,'2035-02-03T00:00:00+08:00','INTERNAL','CANCELLED');
  const pending=(await db.query("INSERT INTO delivery_requests(requested_by,customer_name,delivery_address,delivery_type,requested_date,status) VALUES($1,'Pending request','Synthetic','PROJECT','2035-02-01','PENDING') RETURNING id",[users.SALES])).rows[0];
  await schedule(null,'2035-02-02T12:00:00+08:00','INTERNAL','PLANNED',null,null,pending.id);
  await db.query("INSERT INTO logistics_allocations(delivery_request_id,approval_instance_id,status,details,updated_by) VALUES($1,$2,'DRAFT','{\"transport_mode\":\"OUTSOURCED\"}',$3)",[request.id,approval.id,users.LOGISTICS]);
  server=createApp(db).listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
  const base=`http://127.0.0.1:${server.address().port}/api/reports/management`;
  const period={from:'2035-02-01',to:'2035-02-02'};
  async function call(role,path='',body,expected=200) {
   const response=await fetch(base+path,{method:body?'POST':'GET',headers:{...(role?{Authorization:`Bearer ${tokens[role]}`}:{ }),'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined});
   assert.equal(response.status,expected,`${role} ${path}`);return response;
  }
  const report=(await (await call('MANAGEMENT','?'+new URLSearchParams(period))).json()).report;
  await t.test('scheduled-start MYT boundaries, batch rows, cancelled attempts and legacy categories',()=>{
   const o=report.outsourcing;
   assert.equal(report.metrics.find(m=>m.id==='eligible_requests').value,1);
   assert.equal(o.total,4);assert.equal(o.outsourced,3);assert.equal(o.rate,75);assert.equal(o.internal,1);
   assert.equal(o.external_drivers,1);assert.equal(o.couriers,1);assert.equal(o.unclassified_type,1);assert.equal(o.cancelled,1);
   assert.equal(o.details.length,6);assert.equal(o.excluded,2);assert.equal(o.reasons.find(r=>r.name==='Unclassified / legacy').count,1);
   assert.deepEqual(o.monthly,[{period:'2035-02',total:4,outsourced:3,rate:75}]);
   assert.ok(!JSON.stringify(report).includes('+60199999999'));assert.ok(o.details.some(r=>r.do_number==='DO-REPORT-2'));
   assert.ok(o.details.some(r=>!r.included&&r.status==='CANCELLED'));
   assert.equal(report.performance.pod.rate,0);
   assert.equal(report.performance.pod.missing[0].do_number,'DO-REPORT-3');
   assert.equal(report.performance.vehicle_shortages,1);
   assert.equal(report.performance.driver_shortages,0);
  });
  await t.test('empty denominator and invalid categories are explicit',async()=>{
   const empty=await managementReport(db,{from:'2040-01-01',to:'2040-01-02'});assert.equal(empty.outsourcing.rate,null);
   assert.throws(()=>allocationInput({transport_mode:'OUTSOURCED',outsourcing_reason_category:'INVENTED'}),/supported/);
   assert.equal(allocationInput({transport_mode:'INTERNAL',outsourcing_reason_category:'OTHER'}).outsourcing_reason_category,null);
  });
  const payload={...period,snapshot_id:report.snapshot_id};
  await t.test('only Management/Admin export; invalid formats and input are rejected',async()=>{
   for(const role of [null,'SALES','PROCUREMENT','PRODUCT','LOGISTICS','DRIVER'])for(const format of ['pdf','xlsx'])await call(role,'/export/'+format,payload,role?403:401);
   await call('MANAGEMENT','/export/csv',payload,400);await call('ADMIN','/export/xlsx',{...payload,role:'ADMIN'},400);
   await call('ADMIN','/export/xlsx',{...period},400);
  });
  await t.test('real XLSX preserves detail, text safety, ratios, Unicode and report reference',async()=>{
   const response=await call('MANAGEMENT','/export/xlsx',payload);assert.equal(response.headers.get('cache-control'),'no-store');
   const bytes=Buffer.from(await response.arrayBuffer()),book=new ExcelJS.Workbook();await book.xlsx.load(bytes);
   assert.equal(book.getWorksheet('Summary').getCell('B9').result,0.75);
   const detail=book.getWorksheet('Delivery details');assert.equal(detail.rowCount,11);assert.equal(detail.getCell('E6').value,'=HYPERLINK("https://example.invalid","客户")');
   assert.equal(detail.getCell('E6').formula,undefined);assert.equal(detail.getCell('P7').value,notes);
   assert.equal(book.getWorksheet('Summary').getCell('B4').value,report.snapshot_id);
   assert.equal(book.getWorksheet('Missing POD').getCell('B6').value,'DO-REPORT-3');
   assert.equal(book.getWorksheet('Vehicle usage').getCell('B6').value,1);
   const output=new URL('../../tmp/report-export-uat/',import.meta.url);await mkdir(output,{recursive:true});await writeFile(new URL('management.xlsx',output),bytes);
  });
  await t.test('real PDF is downloadable and uses the same snapshot',async()=>{
   const response=await call('ADMIN','/export/pdf',payload);assert.match(response.headers.get('content-type'),/application\/pdf/);
   const bytes=Buffer.from(await response.arrayBuffer());assert.equal(bytes.subarray(0,5).toString(),'%PDF-');assert.ok(bytes.length>5000);
   await writeFile(new URL('../../tmp/report-export-uat/management.pdf',import.meta.url),bytes);
  });
  await t.test('changed evidence rejects stale exports instead of mixing report versions',async()=>{
   await db.query("UPDATE delivery_schedules SET status='CANCELLED' WHERE id=$1",[active.id]);
   await call('MANAGEMENT','/export/xlsx',payload,409);await call('ADMIN','/export/pdf',payload,409);
  });
  await t.test('reports overdue stops, unscheduled batches, successful PODs and deduplicated trips under a shared region filter',async()=>{
   const trip=(await db.query(`INSERT INTO delivery_trips(vehicle_id,driver_id,delivery_zone,scheduled_start,scheduled_end,max_stops,created_by)
    VALUES($1,$2,'South','2035-01-31T16:00Z','2035-01-31T17:00Z',4,$3) RETURNING id`,[vehicle.id,users.DRIVER,users.LOGISTICS])).rows[0];
   await db.query('UPDATE delivery_schedules SET trip_id=$1,driver_id=$2 WHERE id=$3',[trip.id,users.DRIVER,internal.id]);
   const second=await schedule(batchIds[1],'2035-02-01T00:00:00+08:00','INTERNAL','COMPLETED');
   await db.query('UPDATE delivery_schedules SET trip_id=$1,driver_id=$2 WHERE id=$3',[trip.id,users.DRIVER,second.id]);
   await db.query("INSERT INTO pod_submissions(schedule_id,driver_id,outcome) VALUES($1,$2,'COMPLETED')",[second.id,users.DRIVER]);
   const scope={...period,region:'johor'}, now=new Date('2035-01-31T17:00:01Z');
   const before=await managementReport(db,scope,now);
   assert.deepEqual(before.performance.overdue.map(r=>r.schedule_id),[String(internal.id)]);
   assert.equal(before.performance.pod.rate,50);
   assert.equal(before.performance.drivers[0].scheduled,1);
   assert.equal(before.performance.vehicles[0].completed,0);
   await db.query("UPDATE delivery_schedules SET status='COMPLETED' WHERE id=$1",[internal.id]);
   await db.query("UPDATE delivery_schedules SET status='CANCELLED' WHERE batch_id=$1",[batchIds[3]]);
   const after=await managementReport(db,scope,now);
   assert.equal(after.performance.overdue.length,0);
   assert.deepEqual(after.performance.unscheduled.map(r=>r.do_number),['DO-REPORT-4']);
   assert.equal(after.performance.pod.completed,3);
   assert.equal(after.performance.vehicles[0].completed,1);
   assert.equal(after.performance.drivers[0].completed,1);
   const filtered=(await (await call('MANAGEMENT','?'+new URLSearchParams({...period,region:'Perak'}))).json()).report;
   assert.equal(filtered.outsourcing.total,0);
   assert.equal(filtered.performance.pod.rate,null);
   await call('MANAGEMENT','/export/xlsx',{...filtered.period,snapshot_id:filtered.snapshot_id});
   await call('MANAGEMENT','/export/xlsx',{...scope,snapshot_id:filtered.snapshot_id},409);
  });
  await t.test('overdue notifications use the exact end-time boundary, once per attempt, with concurrent checks and rollback',async()=>{
   async function makeRequest(status='APPROVED') {
    return (await db.query(`INSERT INTO delivery_requests
      (requested_by,customer_name,delivery_address,delivery_type,requested_date,status,so_number,po_number,po_numbers)
      VALUES($1,'Overdue synthetic customer','Synthetic site','PROJECT','2042-01-01',$2,'SO-OVERDUE','PO-A',ARRAY['PO-A','PO-B'])
      RETURNING *`,[users.SALES,status])).rows[0];
   }
   async function makeSchedule(r,status='PLANNED',end='2042-01-01T04:00:00Z',batch=null){
    return (await db.query(`INSERT INTO delivery_schedules
      (delivery_request_id,vehicle_id,scheduled_start,scheduled_end,status,scheduled_by,batch_id)
      VALUES($1,$2,$3::timestamptz-INTERVAL '1 hour',$3,$4,$5,$6) RETURNING id`,
    [r.id,vehicle.id,end,status,users.LOGISTICS,batch])).rows[0].id;
   }
   const r=await makeRequest();
   const batch=(await db.query(`INSERT INTO delivery_batches(delivery_request_id,batch_number,do_number,weight_kg,packages,requested_date,created_by)
    VALUES($1,1,'DO-OVERDUE',1,'[{"unit":"BX","quantity":1,"gross_weight_kg":1}]','2042-01-01',$2) RETURNING id`,[r.id,users.LOGISTICS])).rows[0];
   const attempt=await makeSchedule(r,'IN_PROGRESS','2042-01-01T04:00:00Z',batch.id);
   await makeSchedule(await makeRequest(),'COMPLETED','2042-01-01T03:00:00Z');
   await makeSchedule(await makeRequest(),'CANCELLED','2042-01-01T03:00:00Z');
   await makeSchedule(await makeRequest(),'PLANNED','2042-01-02T04:00:00Z');
   await makeSchedule(await makeRequest('PENDING'));
   // Earlier reporting fixtures would otherwise be overdue under this later test clock.
   await db.query("UPDATE delivery_schedules SET status='CANCELLED' WHERE delivery_request_id IN (SELECT id FROM delivery_requests WHERE requested_date<'2042-01-01')");
   const count=async s=>Number((await db.query('SELECT count(*) n FROM request_status_notifications WHERE event_key=$1',['delivery-overdue:'+s])).rows[0].n);
   assert.equal(await notifyOverdueDeliveries(db,new Date('2042-01-01T04:00:00Z')),0);
   const checks=await Promise.all([0,1].map(()=>notifyOverdueDeliveries(db,new Date('2042-01-01T04:00:00.001Z'))));
   assert.deepEqual(checks.sort(),[0,1]);
   assert.equal(await count(attempt),2);
   const notices=(await db.query('SELECT * FROM request_status_notifications WHERE event_key=$1 ORDER BY recipient_id',['delivery-overdue:'+attempt])).rows;
   assert.deepEqual(notices.map(n=>n.recipient_id).sort(),[users.SALES,users.LOGISTICS].sort());
   assert.equal(notices[0].event_type,'DELIVERY_OVERDUE');
   assert.equal(notices[0].order_snapshot.do_number,'DO-OVERDUE');
   assert.deepEqual(notices[0].order_snapshot.po_numbers,['PO-A','PO-B']);
   assert.equal(notices[0].details.customer_name,'Overdue synthetic customer');
   assert.equal(new Date(notices[0].details.scheduled_end).toISOString(),'2042-01-01T04:00:00.000Z');
   assert.equal(notices[0].details.message,'This delivery has passed its scheduled end time and is still recorded as incomplete. Please confirm the delivery status with Logistics.');
   assert.equal(await notifyOverdueDeliveries(db,new Date('2042-01-01T05:00:00Z')),0);
   await db.query("UPDATE delivery_schedules SET status='CANCELLED' WHERE id=$1",[attempt]);
   const retry=await makeSchedule(r,'PLANNED','2042-01-01T06:00:00Z',batch.id);
   await db.query(`CREATE FUNCTION fail_overdue_notice() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF NEW.event_type='DELIVERY_OVERDUE' THEN RAISE EXCEPTION 'Injected overdue notice failure'; END IF; RETURN NEW; END $$;
    CREATE TRIGGER reject_overdue_notice BEFORE INSERT ON request_status_notifications FOR EACH ROW EXECUTE FUNCTION fail_overdue_notice()`);
   await assert.rejects(notifyOverdueDeliveries(db,new Date('2042-01-01T07:00:00Z')),/Injected/);
   assert.equal(await count(retry),0);
   await db.query('DROP TRIGGER reject_overdue_notice ON request_status_notifications');
   assert.equal(await notifyOverdueDeliveries(db,new Date('2042-01-01T07:00:00Z')),1);
   assert.equal(await count(retry),2);
  });
  await t.test('oversized reports fail explicitly instead of silently truncating evidence',async()=>{
   await db.query(`INSERT INTO delivery_schedules(delivery_request_id,vehicle_id,scheduled_start,scheduled_end,status,scheduled_by)
    SELECT $1,$2,'2035-02-01T10:00:00+08:00'::timestamptz,'2035-02-01T11:00:00+08:00'::timestamptz,'CANCELLED',$3 FROM generate_series(1,10001)`,[request.id,vehicle.id,users.LOGISTICS]);
   await call('MANAGEMENT','?'+new URLSearchParams(period),undefined,422);
   await call('ADMIN','/export/xlsx',payload,422);
  });
 }finally{if(server)await new Promise(resolve=>server.close(resolve));await db?.end();await pool.end();}
});
