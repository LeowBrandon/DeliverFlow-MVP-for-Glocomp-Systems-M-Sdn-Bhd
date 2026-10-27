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
  await schedule(batchIds[0],'2035-02-01T00:00:00+08:00','INTERNAL','PLANNED');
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
  await t.test('oversized reports fail explicitly instead of silently truncating evidence',async()=>{
   await db.query(`INSERT INTO delivery_schedules(delivery_request_id,vehicle_id,scheduled_start,scheduled_end,status,scheduled_by)
    SELECT $1,$2,'2035-02-01T10:00:00+08:00'::timestamptz,'2035-02-01T11:00:00+08:00'::timestamptz,'CANCELLED',$3 FROM generate_series(1,10001)`,[request.id,vehicle.id,users.LOGISTICS]);
   await call('MANAGEMENT','?'+new URLSearchParams(period),undefined,422);
   await call('ADMIN','/export/xlsx',payload,422);
  });
 }finally{if(server)await new Promise(resolve=>server.close(resolve));await db?.end();await pool.end();}
});
