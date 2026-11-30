import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {readFile,readdir,writeFile} from 'node:fs/promises';
import ExcelJS from 'exceljs';
import pg from 'pg';
import pool from '../src/config/db.js';
import {createApp} from '../server.js';
import {hashToken} from '../src/auth.js';
import {saveActualCost} from '../src/services/actualCosts.js';
import {managementReport} from '../src/services/managementReport.js';

test('Actual delivery costs: permissions, immutable history, exact reports and exports',{timeout:90000},async t=>{
 const schema=`df_costs_${Date.now()}_${randomBytes(3).toString('hex')}`;let db,server;
 try {
  await pool.query(`CREATE SCHEMA ${schema}`);console.log('Actual costs test schema retained:',schema);
  db=new pg.Pool({...pool.options,password:pool.options.password,options:`-c search_path=${schema}`});
  const dir=new URL('../../database/migrations/',import.meta.url);for(const file of (await readdir(dir)).filter(f=>/^\d{3}_.+\.sql$/.test(f)).sort())await db.query(await readFile(new URL(file,dir),'utf8'));
  const users={},tokens={};for(const role of ['SALES','PROCUREMENT','PRODUCT','LOGISTICS','MANAGEMENT','ADMIN','DRIVER']) {
   users[role]=(await db.query('INSERT INTO app_users(full_name,email,role) VALUES($1,$2,$1) RETURNING id',[role,role+'@actual-cost.test.invalid'])).rows[0].id;
   tokens[role]=randomBytes(32).toString('hex');await db.query("INSERT INTO api_access_tokens(user_id,token_hash,expires_at) VALUES($1,$2,NOW()+INTERVAL '1 hour')",[users[role],hashToken(tokens[role])]);
  }
  server=createApp(db).listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const root=`http://127.0.0.1:${server.address().port}/api`;
  const send=(role,method,path,body)=>fetch(root+path,{method,headers:{...(role?{Authorization:`Bearer ${tokens[role]}`} : {}),'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
  async function call(role,method,path,body,expected=200){const res=await send(role,method,path,body),data=await res.json();assert.equal(res.status,expected,data.error??res.status);return data;}
  let sequence=0;
  async function fixture({estimate='100.00',status='APPROVED',date='2036-04-01',attempts=['COMPLETED'],batches=false}={}) {
   const n=++sequence,r=(await db.query(`INSERT INTO delivery_requests(requested_by,customer_name,delivery_address,delivery_type,requested_date,status,shipment_weight_kg,so_number,po_numbers,estimated_cost_rm,requires_batch_plan,priority_review_required,packages)
    VALUES($1,$2,'Synthetic cost destination','PROJECT',$3,$4,10,$5,$6,$7,$8,FALSE,'[{"unit":"BX","quantity":2,"gross_weight_kg":5}]') RETURNING *`,[users.SALES,'Synthetic cost customer '+n,date,status,'SO-COST-'+n,['PO-COST-A','PO-COST-B'],estimate,batches])).rows[0];
   const schedules=[];for(let i=0;i<attempts.length;i++){
    const batch=batches?(await db.query(`INSERT INTO delivery_batches(delivery_request_id,batch_number,do_number,weight_kg,packages,requested_date,created_by)
      VALUES($1,$2,$3,5,'[{"unit":"BX","quantity":1,"gross_weight_kg":5}]',$4,$5) RETURNING id`,[r.id,i+1,'DO-COST-'+n+'-'+(i+1),date,users.LOGISTICS])).rows[0].id:null;
    schedules.push((await db.query(`INSERT INTO delivery_schedules(delivery_request_id,scheduled_start,scheduled_end,status,scheduled_by,batch_id)
      VALUES($1,($2::date+TIME '10:00') AT TIME ZONE 'Asia/Kuala_Lumpur',($2::date+TIME '12:00') AT TIME ZONE 'Asia/Kuala_Lumpur',$3,$4,$5) RETURNING *`,[r.id,date,attempts[i],users.LOGISTICS,batch])).rows[0]);
   }
   return {r,s:schedules[0],schedules};
  }
  const path=s=>`/schedules/${s.id}/actual-cost`;
  const put=(s,amount='12.30',patch={},expected=200)=>call('LOGISTICS','PUT',path(s),{actual_cost_rm:amount,expected_version:0,...patch},expected);
  const get=(s,role='LOGISTICS')=>call(role,'GET',path(s));
  await t.test('Logistics writes; Management/Admin read; requester/driver denied; service ignores forged roles',async()=>{
   const f=await fixture();for(const role of [null,'SALES','PROCUREMENT','PRODUCT','DRIVER'])await call(role,'GET',path(f.s),undefined,role?403:401);
   for(const role of [null,'SALES','PROCUREMENT','PRODUCT','DRIVER','MANAGEMENT','ADMIN'])await call(role,'PUT',path(f.s),{actual_cost_rm:'1',expected_version:0},role?403:401);
   for(const role of ['LOGISTICS','MANAGEMENT','ADMIN'])assert.equal((await get(f.s,role)).cost,null);
   await assert.rejects(saveActualCost(db,{id:users.SALES,role:'LOGISTICS'},f.s.id,{actual_cost_rm:'1',expected_version:0}),e=>e.status===403);
   await db.query('UPDATE app_users SET is_active=FALSE WHERE id=$1',[users.LOGISTICS]);await assert.rejects(saveActualCost(db,{id:users.LOGISTICS},f.s.id,{actual_cost_rm:'1',expected_version:0}),e=>e.status===403);await db.query('UPDATE app_users SET is_active=TRUE WHERE id=$1',[users.LOGISTICS]);
  });
  await t.test('amount validation preserves decimal values and distinguishes explicit zero from missing',async()=>{
   const f=await fixture();for(const value of [-1,1.23,null,'','-1','1e3','01.00','1.001','10000000000.00','NaN','Infinity'])await put(f.s,value,{},400);
   await put(f.s,'0',{role:'ADMIN'},400);await put(f.s,'0',{expected_version:-1},400);await put(f.s,'0',{expected_version:'0'},400);
   assert.equal((await get(f.s)).cost,null);const zero=await put(f.s,'0');assert.equal(zero.actual_cost_rm,'0.00');assert.equal((await get(f.s)).cost.actual_cost_rm,'0.00');
   const max=await fixture();assert.equal((await put(max.s,'9999999999.99')).actual_cost_rm,'9999999999.99');
  });
  await t.test('create/correct stores actor, invoice and reason atomically without changing estimate, POD or schedule',async()=>{
   const f=await fixture(),before=JSON.stringify(f.s);await put(f.s,'10.1',{invoice_reference:' =SUM(1,2) ',notes:'Synthetic billed charge'});
   const first=await get(f.s);assert.equal(first.cost.invoice_reference,'=SUM(1,2)');assert.equal(first.history.length,1);assert.equal(first.cost.updated_by,users.LOGISTICS);assert.equal(first.cost.actual_cost_rm,'10.10');
   await put(f.s,'20',{expected_version:1},400);await put(f.s,'20',{expected_version:1,change_reason:'Invoice correction'});const next=await get(f.s,'MANAGEMENT');assert.equal(next.cost.version,2);assert.equal(next.history.length,2);assert.equal(next.history[1].actual_cost_rm,'10.10');assert.equal(next.history[0].change_reason,'Invoice correction');
   assert.equal(JSON.stringify((await db.query('SELECT * FROM delivery_schedules WHERE id=$1',[f.s.id])).rows[0]),before);assert.equal((await db.query('SELECT estimated_cost_rm FROM delivery_requests WHERE id=$1',[f.r.id])).rows[0].estimated_cost_rm,'100.00');assert.equal((await db.query('SELECT count(*)::int n FROM pod_submissions WHERE schedule_id=$1',[f.s.id])).rows[0].n,0);
   await assert.rejects(db.query('UPDATE delivery_actual_cost_history SET actual_cost_rm=actual_cost_rm WHERE schedule_id=$1',[f.s.id]),/cannot be changed/);await assert.rejects(db.query('DELETE FROM delivery_actual_cost_history WHERE schedule_id=$1',[f.s.id]),/cannot be changed/);
  });
  await t.test('stale and simultaneous corrections cannot overwrite a newer invoice; audit failure rolls back everything',async()=>{
   const f=await fixture();await put(f.s,'1');const results=await Promise.all(['2','3'].map(amount=>send('LOGISTICS','PUT',path(f.s),{actual_cost_rm:amount,expected_version:1,change_reason:'Concurrent correction'})));assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);assert.equal((await get(f.s)).history.length,2);
   await db.query("CREATE FUNCTION fail_cost_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.entity_type='delivery_actual_cost' THEN RAISE EXCEPTION 'synthetic audit failure'; END IF; RETURN NEW; END $$");await db.query('CREATE TRIGGER fail_cost_audit BEFORE INSERT ON configuration_audit_records FOR EACH ROW EXECUTE FUNCTION fail_cost_audit()');
   const before=await get(f.s);await put(f.s,'4',{expected_version:2,change_reason:'Must roll back'},500);assert.deepEqual(await get(f.s),before);const fresh=await fixture();await put(fresh.s,'5',{},500);assert.equal((await get(fresh.s)).cost,null);assert.equal((await get(fresh.s)).history.length,0);await db.query('DROP TRIGGER fail_cost_audit ON configuration_audit_records');
  });
  await t.test('cancelled attempts/requests retain billable costs; pending requests cannot bypass approval',async()=>{
   const f=await fixture({status:'CANCELLED',attempts:['CANCELLED']});await put(f.s,'15.00');assert.equal((await get(f.s)).cost.actual_cost_rm,'15.00');
   const pending=await fixture({status:'PENDING'});await put(pending.s,'1',{},409);await call('LOGISTICS','GET','/schedules/99999999/actual-cost',undefined,404);
  });
  await t.test('report uses exact cents, counts one estimate per request, includes retry costs and waits for full coverage',async()=>{
   const date='2037-06-01',a=await fixture({date,estimate:'0.50',batches:true,attempts:['COMPLETED','COMPLETED']}),retry=await fixture({date,estimate:'100.00',attempts:['CANCELLED','COMPLETED']}),missing=await fixture({date,estimate:'77.00'}),partial=await fixture({date,estimate:'200.00',batches:true,attempts:['COMPLETED','PLANNED']}),excluded=await fixture({date,status:'CANCELLED',attempts:['CANCELLED']}),unscheduled=await fixture({date,attempts:[]});
   await put(a.schedules[0],'0.10');await put(a.schedules[1],'0.20');await put(retry.schedules[0],'20.00');await put(retry.schedules[1],'90.00');await put(partial.schedules[0],'10.00');await put(excluded.s,'25.00');
   // An attempt scheduled outside the requested-date cohort still belongs to this request's lifetime cost.
   await db.query("UPDATE delivery_schedules SET scheduled_start='2037-07-01T10:00+08:00',scheduled_end='2037-07-01T12:00+08:00' WHERE id=$1",[retry.schedules[0].id]);
   const report=await managementReport(db,{from:date,to:date}),c=report.costs;assert.equal(c.known_actual_cost_rm,'120.30');assert.equal(c.missing_attempt_costs,2);assert.equal(c.unscheduled_requests,1);assert.equal(c.comparable_requests,2);assert.equal(c.comparable_estimated_cost_rm,'100.50');assert.equal(c.comparable_actual_cost_rm,'110.30');assert.equal(c.variance_rm,'9.80');assert.equal(c.excluded_actual_cost_rm,'25.00');assert.equal(c.excluded_recorded_attempts,1);
   const find=f=>c.requests.find(r=>r.request_id===f.r.id);assert.equal(find(a).variance_rm,'-0.20');assert.equal(find(a).estimated_cost_rm,'0.50');assert.equal(find(a).attempt_count,2);assert.equal(find(missing).known_actual_cost_rm,null);assert.equal(find(partial).variance_rm,null);assert.equal(find(unscheduled).known_actual_cost_rm,null);assert.equal(find(retry).known_actual_cost_rm,'110.00');assert.equal(c.attempts.find(s=>s.schedule_id===a.s.id).do_number,'DO-COST-'+(sequence-5)+'-1');
   const empty=await managementReport(db,{from:'2020-01-01',to:'2020-01-01'});assert.equal(empty.costs.known_actual_cost_rm,null);assert.equal(empty.costs.variance_rm,null);
   const before=report.snapshot_id;await put(missing.s,'0.00');const after=await managementReport(db,{from:date,to:date});assert.notEqual(after.snapshot_id,before);assert.equal(after.costs.missing_attempt_costs,1);assert.equal(after.costs.requests.find(r=>r.request_id===missing.r.id).known_actual_cost_rm,'0.00');
  });
  await t.test('protected PDF/Excel exports include cost summary and literal invoice references; stale costs require refresh',async()=>{
   const period={from:'2036-04-01',to:'2036-04-01'},f=await fixture();await put(f.s,'12.34',{invoice_reference:'=HYPERLINK("https://example.invalid","Invoice")'});
   for(const role of ['SALES','LOGISTICS','DRIVER'])await call(role,'GET','/reports/management?'+new URLSearchParams(period),undefined,403);
   const {report}=await call('MANAGEMENT','GET','/reports/management?'+new URLSearchParams(period));
   const excel=await send('MANAGEMENT','POST','/reports/management/export/xlsx',{...period,snapshot_id:report.snapshot_id});assert.equal(excel.status,200);const book=new ExcelJS.Workbook();await book.xlsx.load(Buffer.from(await excel.arrayBuffer()));assert.ok(book.getWorksheet('Cost summary'));assert.ok(book.getWorksheet('Costs by request'));const sheet=book.getWorksheet('Costs by delivery');let invoice;sheet.eachRow(row=>{if(row.getCell(1).value===f.s.id)invoice=row.getCell(10).value});assert.equal(invoice,'=HYPERLINK("https://example.invalid","Invoice")');
   const pdf=await send('ADMIN','POST','/reports/management/export/pdf',{...period,snapshot_id:report.snapshot_id});assert.equal(pdf.status,200);const bytes=Buffer.from(await pdf.arrayBuffer());assert.equal(bytes.subarray(0,5).toString(),'%PDF-');await writeFile(new URL('../../tmp/actual-cost-report-test.pdf',import.meta.url),bytes);
   await put(f.s,'12.35',{expected_version:1,change_reason:'Updated invoice'});await call('MANAGEMENT','POST','/reports/management/export/xlsx',{...period,snapshot_id:report.snapshot_id},409);
  });
 } finally {if(server){server.closeAllConnections?.();await new Promise(r=>server.close(r));}if(db)await db.end();await pool.end();}
});
