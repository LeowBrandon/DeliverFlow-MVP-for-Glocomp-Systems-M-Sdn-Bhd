import {requestFixture} from './helpers/projectFixture.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import pg from 'pg';
import ExcelJS from 'exceljs';
import pool from '../src/config/db.js';
import {createApp} from '../server.js';
import {hashToken} from '../src/auth.js';
import {uploadPodPhoto} from './helpers/podEvidence.js';

test('multiple Glocomp supplier POs: migration, requests, search, reports and immutable evidence',{timeout:90000},async t=>{
  const schema=`df_multi_po_${Date.now()}_${randomBytes(3).toString('hex')}`;let db,server;
  try {
    await pool.query(`CREATE SCHEMA ${schema}`);console.log('Multi-PO test schema retained:',schema);
    db=new pg.Pool({...pool.options,password:pool.options.password,options:`-c search_path=${schema}`});
    const dir=new URL('../../database/migrations/',import.meta.url),files=(await readdir(dir)).filter(f=>/^\d{3}_.+\.sql$/.test(f)).sort();
    for(const file of files.filter(f=>f<'028'))await db.query(await readFile(new URL(file,dir),'utf8'));
    await db.query(await readFile(new URL('../../database/seeds/001_demo_approval_workflows.sql',import.meta.url),'utf8'));
    const users={},tokens={};
    for(const role of ['SALES','PROCUREMENT','PRODUCT','LOGISTICS','MANAGEMENT','ADMIN','DRIVER']) {
      users[role]=(await db.query('INSERT INTO app_users(full_name,email,role) VALUES($1,$2,$1) RETURNING id',[role,role+'@multi-po.test.invalid'])).rows[0].id;
      tokens[role]=randomBytes(32).toString('hex');await db.query("INSERT INTO api_access_tokens(user_id,token_hash,expires_at) VALUES($1,$2,NOW()+INTERVAL '1 hour')",[users[role],hashToken(tokens[role])]);
    }
    const vehicle=(await db.query("INSERT INTO vehicles(plate_number,vehicle_type,max_load_kg) VALUES('MULTI-PO-TEST','VAN',1000) RETURNING id")).rows[0].id;
    const legacy=(await db.query(`INSERT INTO delivery_requests(requested_by,customer_name,delivery_address,delivery_type,requested_date,status,so_number,po_number)
      VALUES($1,'Synthetic legacy','Synthetic','PROJECT','2036-02-02','APPROVED','SO-LEGACY','PO-LEGACY') RETURNING id`,[users.SALES])).rows[0];
    const legacySnapshot={request_id:legacy.id,so_number:'SO-LEGACY',po_number:'PO-LEGACY'};
    await db.query(`INSERT INTO delivery_approval_instances(delivery_request_id,source_workflow_id,workflow_name_snapshot,conditions_snapshot,request_snapshot)
      SELECT $1,id,name,'{}',$2 FROM approval_workflows ORDER BY id LIMIT 1`,[legacy.id,JSON.stringify(legacySnapshot)]);
    const oldSchedule=(await db.query(`INSERT INTO delivery_schedules(delivery_request_id,vehicle_id,scheduled_start,scheduled_end,scheduled_by,status)
      VALUES($1,$2,'2036-02-02T06:00:00+08:00','2036-02-02T07:00:00+08:00',$3,'COMPLETED') RETURNING id`,[legacy.id,vehicle,users.LOGISTICS])).rows[0];
    const oldPod=(await db.query("INSERT INTO pod_submissions(schedule_id,outcome,order_snapshot) VALUES($1,'COMPLETED',$2) RETURNING id",[oldSchedule.id,JSON.stringify(legacySnapshot)])).rows[0];
    await db.query('INSERT INTO completion_notifications(recipient_id,delivery_request_id,pod_submission_id,order_snapshot) VALUES($1,$2,$3,$4)',[users.SALES,legacy.id,oldPod.id,JSON.stringify(legacySnapshot)]);
    async function oldSnapshots(){return (await db.query(`SELECT (SELECT request_snapshot FROM delivery_approval_instances WHERE delivery_request_id=$1) AS approval,
      (SELECT order_snapshot FROM pod_submissions WHERE id=$2) AS pod,(SELECT order_snapshot FROM completion_notifications WHERE pod_submission_id=$2) AS notice`,[legacy.id,oldPod.id])).rows[0];}
    const before=await oldSnapshots();
    for(const file of files.filter(f=>f>='028'))await db.query(await readFile(new URL(file,dir),'utf8'));
    // Existing scheduling regressions exercise pre-039 approval requirements.
    await db.query('ALTER TABLE delivery_requests ALTER COLUMN requires_project_cost_approval SET DEFAULT FALSE');
    await db.query('ALTER TABLE delivery_requests ALTER COLUMN requires_batch_plan SET DEFAULT FALSE');
    await db.query("INSERT INTO driver_contacts(driver_id,phone_e164,updated_by) VALUES($1,'+60123456789',$2)",[users.DRIVER,users.LOGISTICS]);
    await db.query("INSERT INTO delivery_pricing(delivery_type,base_cost_rm,per_kg_rm,updated_by) VALUES('PROJECT',300,0,$1),('NORMAL',100,0,$1)",[users.MANAGEMENT]);
    server=createApp(db).listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const root=`http://127.0.0.1:${server.address().port}`;
    async function response(role,method,path,body,expected=200){const res=await fetch(root+'/api'+path,{method,headers:{...(role?{Authorization:`Bearer ${tokens[role]}`} : {}),'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});assert.equal(res.status,expected,`${method} ${path}: ${res.status===expected?'':await res.text()}`);return res;}
    async function call(...args){return (await response(...args)).json();}
    const input=requestFixture({so_number:'SO-MULTI',po_numbers:[' PO 1061443 ','PO 1061445','po 1061443'],customer_contact_phone:'+60000000000',customer_name:'Synthetic multi PO',delivery_address:'Synthetic address',delivery_type:'PROJECT',requested_date:'2036-02-02',shipment_weight_kg:10});
    const get=r=>call('LOGISTICS','GET',`/requests/${r.id}`);
    const create=async(patch={},role='SALES')=>(await call(role,'POST','/requests',requestFixture({...input,...patch}),201)).request;
    async function correct(r,request,role='LOGISTICS',expected=200){const v=await get(r);return call(role,'POST',`/requests/${r.id}/correct`,{request,reason:'Correct supplier purchase orders',approval_instance_id:v.approval_instance.id},expected);}
    async function approve(r){let v=await get(r);await call('LOGISTICS','PUT',`/requests/${r.id}/priority`,{priority:'NORMAL',urgency:'NORMAL',approval_instance_id:v.approval_instance.id,reason:'Synthetic review'});v=await get(r);await call('LOGISTICS','PUT',`/requests/${r.id}/packaging`,{packages:[{unit:'BX',quantity:1,gross_weight_kg:10}],expected_packages:[],approval_instance_id:v.approval_instance.id});for(let i=0;i<5;i++){v=await get(r);const step=v.steps.find(s=>s.status==='READY');if(!step)return;await call(step.approver_role,'POST',`/requests/${r.id}/approvals/${step.id}`,{decision:'APPROVED'});}throw Error('Approval did not complete');}
    let multi;
    await t.test('migration backfills only request arrays and leaves all legacy evidence byte-equivalent',async()=>{
      const r=(await db.query('SELECT po_number,po_numbers FROM delivery_requests WHERE id=$1',[legacy.id])).rows[0];assert.deepEqual(r,{po_number:'PO-LEGACY',po_numbers:['PO-LEGACY']});
      assert.deepEqual(await oldSnapshots(),before);assert.equal(Object.hasOwn((await oldSnapshots()).pod,'po_numbers'),false);
    });
    await t.test('Normal/Project submissions normalize multiple optional POs for every requester team',async()=>{
      multi=await create();assert.deepEqual(multi.po_numbers,['PO 1061443','PO 1061445']);assert.equal(multi.po_number,'PO 1061443');
      assert.deepEqual((await get(multi)).approval_instance.request_snapshot.po_numbers,multi.po_numbers);
      for(const role of ['SALES','PROCUREMENT','PRODUCT'])for(const delivery_type of ['PROJECT','NORMAL']) {
        const r=await create({delivery_type,...(delivery_type==='NORMAL'?{preferred_run:'MORNING'}:{}),po_numbers:[]},role);assert.equal(r.po_number,null);assert.deepEqual(r.po_numbers,[]);
      }
      const old=await create({po_numbers:undefined,po_number:' PO-OLD-CLIENT '});assert.deepEqual(old.po_numbers,['PO-OLD-CLIENT']);
      for(const patch of [{po_numbers:null},{po_numbers:'PO-STRING'},{po_numbers:[null]},{po_numbers:[123]},{po_numbers:[' ']},{po_numbers:[['nested']]},{po_numbers:['x'.repeat(101)]},{po_numbers:Array(51).fill('PO')},{po_numbers:[],po_number:'PO-X'}])await call('SALES','POST','/requests',{...input,...patch},400);
    });
    await t.test('secondary PO search and pagination preserve requester ownership and details',async()=>{
      await create({so_number:'SO-OTHER-OWNER'},'PROCUREMENT');
      const found=await call('SALES','GET','/requests?q=1061445&limit=1');assert.equal(found.requests.length,1);assert.equal(found.requests[0].id,multi.id);assert.deepEqual(found.requests[0].po_numbers,multi.po_numbers);
      assert.equal((await call('PRODUCT','GET','/requests?q=1061445')).requests.length,0);
      await call('PRODUCT','GET',`/requests/${multi.id}`,undefined,404);
    });
    await t.test('corrections audit complete PO lists, notify Sales and preserve original approval requirements',async()=>{
      const r=await create(),old=(await get(r)).approval_instance;
      const updated=await correct(r,{...input,po_numbers:['PO-NEW-A','PO-NEW-B']});assert.equal(updated.request.status,'PENDING');assert.deepEqual(updated.request.po_numbers,['PO-NEW-A','PO-NEW-B']);
      const after=await get(r);assert.deepEqual(after.previous_approvals.find(a=>a.id===old.id).request_snapshot.po_numbers,['PO 1061443','PO 1061445']);
      const updates=await call('SALES','GET','/request-updates'),notice=updates.find(n=>n.delivery_request_id===r.id);
      assert.deepEqual(notice.order_snapshot.po_numbers,['PO-NEW-A','PO-NEW-B']);assert.deepEqual(notice.changes.find(c=>c.field==='po_numbers').before,['PO 1061443','PO 1061445']);
      const audit=(await db.query("SELECT before_value,after_value FROM configuration_audit_records WHERE entity_type='request_correction' AND entity_id=$1 ORDER BY id DESC LIMIT 1",[r.id])).rows[0];assert.deepEqual(audit.after_value.po_numbers,['PO-NEW-A','PO-NEW-B']);
      const legacyBody={...input,po_numbers:undefined,po_number:'PO-NEW-A'};await correct(r,legacyBody);assert.deepEqual((await get(r)).request.po_numbers,['PO-NEW-A','PO-NEW-B']);
      await correct(r,{...legacyBody,po_number:'PO-ACCIDENTAL-LOSS'},'LOGISTICS',409);
      await correct(r,{...input,po_numbers:[]});assert.deepEqual((await get(r)).request.po_numbers,[]);
    });
    await t.test('database projection stays synchronized and rejects malformed array writes',async()=>{
      await db.query('UPDATE delivery_requests SET po_numbers=$2 WHERE id=$1',[legacy.id,[' PO-A ','po-a','PO-B']]);
      assert.deepEqual((await db.query('SELECT po_number,po_numbers FROM delivery_requests WHERE id=$1',[legacy.id])).rows[0],{po_number:'PO-A',po_numbers:['PO-A','PO-B']});
      await db.query("UPDATE delivery_requests SET po_number='PO-LEGACY-WRITE' WHERE id=$1",[legacy.id]);
      assert.deepEqual((await db.query('SELECT po_numbers FROM delivery_requests WHERE id=$1',[legacy.id])).rows[0].po_numbers,['PO-LEGACY-WRITE']);
      for(const values of [[null],[''],['x'.repeat(101)]])await assert.rejects(db.query('UPDATE delivery_requests SET po_numbers=$2 WHERE id=$1',[legacy.id,values]),error=>error.code==='23514');
      assert.deepEqual(await oldSnapshots(),before);
    });
    await t.test('driver references, new POD snapshots and completion notices contain every PO',async()=>{
      await approve(multi);
      const schedule=await call('LOGISTICS','POST',`/requests/${multi.id}/schedule`,{vehicle_id:vehicle,driver_id:users.DRIVER,scheduled_start:'2036-02-02T09:00:00+08:00',scheduled_end:'2036-02-02T10:00:00+08:00'},201);
      const preview=await call('LOGISTICS','POST',`/schedules/${schedule.id}/notification-preview`,{replace_link:true},201),secret=preview.url.split('/').at(-1);
      assert.match(preview.message,/PO 1061443, PO 1061445/);
      assert.deepEqual((await call('DRIVER','GET',`/driver/deliveries/${schedule.id}`)).po_numbers,multi.po_numbers);
      const page=await fetch(root+`/pod/${secret}`),html=await page.text();assert.equal(page.status,200);assert.match(html,/PO 1061445/);
      await uploadPodPhoto(root,secret);await call(null,'POST',`/pod/${secret}/submit`,{outcome:'COMPLETED',po_numbers:['FORGED']},400);
      const done=await call(null,'POST',`/pod/${secret}/submit`,{outcome:'COMPLETED'});assert.deepEqual(done.order_snapshot.po_numbers,multi.po_numbers);
      const notice=(await call('SALES','GET','/notifications')).find(n=>n.pod_submission_id===done.submission_id);assert.deepEqual(notice.order_snapshot.po_numbers,multi.po_numbers);
      await db.query("UPDATE delivery_requests SET po_numbers=ARRAY['PO-LATER'] WHERE id=$1",[multi.id]);
      assert.deepEqual((await get(multi)).pods[0].order_snapshot.po_numbers,multi.po_numbers);
      assert.deepEqual((await call('SALES','GET','/notifications')).find(n=>n.pod_submission_id===done.submission_id).order_snapshot.po_numbers,multi.po_numbers);
    });
    await t.test('management report and real Excel export preserve all purchase orders as text',async()=>{
      await db.query('UPDATE delivery_requests SET po_numbers=$2 WHERE id=$1',[multi.id,['PO-REPORT-A','=PO-REPORT-B']]);
      const report=(await call('MANAGEMENT','GET','/reports/management?from=2036-02-02&to=2036-02-02')).report;
      const detail=report.outsourcing.details.find(r=>r.request_id===multi.id);assert.deepEqual(detail.po_numbers,['PO-REPORT-A','=PO-REPORT-B']);
      const res=await response('MANAGEMENT','POST','/reports/management/export/xlsx',{from:report.period.from,to:report.period.to,snapshot_id:report.snapshot_id});
      const book=new ExcelJS.Workbook();await book.xlsx.load(Buffer.from(await res.arrayBuffer()));const sheet=book.getWorksheet('Delivery details');
      const row=sheet.getRows(6,sheet.rowCount-5).find(r=>r.getCell(2).value===`DF-${multi.id.padStart(4,'0')}`);
      assert.equal(row.getCell(10).value,'PO-REPORT-A, =PO-REPORT-B');assert.equal(row.getCell(10).formula,undefined);
    });
    await t.test('audit failure rolls back multiple-PO correction and its notification',async()=>{
      const r=await create(),old=(await get(r)).request;
      await db.query("CREATE FUNCTION fail_po_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.entity_type='request_correction' THEN RAISE EXCEPTION 'synthetic failure'; END IF; RETURN NEW; END $$");
      await db.query('CREATE TRIGGER fail_po_audit BEFORE INSERT ON configuration_audit_records FOR EACH ROW EXECUTE FUNCTION fail_po_audit()');
      await correct(r,{...input,po_numbers:['PO-ROLLBACK']},'LOGISTICS',500);
      assert.deepEqual((await get(r)).request.po_numbers,old.po_numbers);
      assert.equal((await call('SALES','GET','/request-updates')).filter(n=>n.delivery_request_id===r.id).length,0);
    });
  } finally {if(server){server.closeAllConnections?.();await new Promise(r=>server.close(r));}if(db)await db.end();await pool.end();}
});
