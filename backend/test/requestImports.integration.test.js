import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import pg from 'pg';
import ExcelJS from 'exceljs';
import pool from '../src/config/db.js';
import {createApp} from '../server.js';
import {hashToken} from '../src/auth.js';
import {importColumns,IMPORT_BYTES} from '../src/services/requestImportFile.js';

test('request imports: preview, atomic confirmation, authorization and idempotency',{timeout:120000},async t=>{
 const schema=`df_import_${Date.now()}_${randomBytes(3).toString('hex')}`;let db,server;
 try {
  await pool.query(`CREATE SCHEMA ${schema}`);console.log('Request-import test schema retained:',schema);
  db=new pg.Pool({...pool.options,password:pool.options.password,options:`-c search_path=${schema}`});
  const dir=new URL('../../database/migrations/',import.meta.url);
  for(const file of (await readdir(dir)).filter(f=>/^\d{3}_.+\.sql$/.test(f)).sort())await db.query(await readFile(new URL(file,dir),'utf8'));
  await db.query(await readFile(new URL('../../database/seeds/001_demo_approval_workflows.sql',import.meta.url),'utf8'));
  const users={},tokens={};
  for(const role of ['SALES','PROCUREMENT','PRODUCT','LOGISTICS','MANAGEMENT','ADMIN','DRIVER','OTHER_SALES']) {
   const actual=role==='OTHER_SALES'?'SALES':role;
   users[role]=(await db.query('INSERT INTO app_users(full_name,email,role) VALUES($1,$2,$3) RETURNING id',[role,role+'@imports.test.invalid',actual])).rows[0].id;
   tokens[role]=randomBytes(32).toString('hex');await db.query("INSERT INTO api_access_tokens(user_id,token_hash,expires_at) VALUES($1,$2,NOW()+INTERVAL '1 hour')",[users[role],hashToken(tokens[role])]);
  }
  await db.query("INSERT INTO delivery_pricing(delivery_type,base_cost_rm,per_kg_rm,updated_by) VALUES('NORMAL',100,2,$1),('PROJECT',300,2,$1)",[users.MANAGEMENT]);
  server=createApp(db).listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const base=`http://127.0.0.1:${server.address().port}/api/request-imports`;
  async function call(role,path='',body,expected=200) {
   const r=await fetch(base+path,{method:body===undefined?'GET':'POST',headers:{...(role?{Authorization:`Bearer ${tokens[role]}`} : {}),'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});const data=await r.json();assert.equal(r.status,expected,`${path}: ${data.error??r.status}`);return data;
  }
  const value=(ref,patch={})=>({import_reference:ref,so_number:'SO-IMPORT',glocomp_purchase_orders:'PO-A; PO-B; po-a',customer_name:'Synthetic customer',delivery_address:'Synthetic Deliver To, Unit 2\nExample street',contact_name:'Synthetic contact',contact_phone:'03-1234 5678',delivery_type:'NORMAL',requested_delivery_date:'2036-03-02',departure:'MORNING',destination_region:'Johor',delivery_locality:'Synthetic import locality',destination_country:'',estimated_weight_kg:'10',requirements:'',...patch});
  const csv=rows=>Buffer.from('\uFEFF'+[importColumns.map(([key])=>key),...rows.map(row=>importColumns.map(([key])=>row[key]??''))].map(cells=>cells.map(v=>'"'+String(v).replaceAll('"','""')+'"').join(',')).join('\r\n'));
  async function upload(role,rows,expected=200,name='requests.csv',bytes=csv(rows)) {
   const r=await fetch(base+'/preview',{method:'POST',headers:{...(role?{Authorization:`Bearer ${tokens[role]}`} : {}),'Content-Type':'application/octet-stream','X-File-Name':encodeURIComponent(name)},body:bytes});const data=await r.json();assert.equal(r.status,expected,`upload: ${data.error??r.status}`);return data;
  }
  const total=async table=>Number((await db.query(`SELECT count(*) AS n FROM ${table}`)).rows[0].n);
  let first;
  await t.test('only requester teams can download templates, preview and confirm; identity/cost/status headers are rejected',async()=>{
   for(const role of ['LOGISTICS','MANAGEMENT','ADMIN','DRIVER']){await call(role,'/template?format=csv',undefined,403);await upload(role,[value('DENIED')],403);await call(role,'/00000000-0000-0000-0000-000000000000/confirm',{},403);}
   await upload(null,[value('NOAUTH')],401);
   const forged=csv([value('FORGED')]).toString('utf8').replace('"import_reference"','"requested_by"');await upload('SALES',[],422,'bad.csv',Buffer.from(forged));
   const tpl=await fetch(base+'/template?format=xlsx',{headers:{Authorization:`Bearer ${tokens.SALES}`}});assert.equal(tpl.status,200);const book=new ExcelJS.Workbook();await book.xlsx.load(Buffer.from(await tpl.arrayBuffer()));assert.equal(book.worksheets.length,1);assert.equal(book.worksheets[0].getCell('A1').value,'import_reference');assert.equal(book.worksheets[0].getColumn(7).numFmt,'@');
  });
  await t.test('invalid rows block the whole file and preview never creates requests, snapshots or learned localities',async()=>{
   const n=await total('delivery_requests'),localities=await total('delivery_localities');
   const bad=await upload('SALES',[value('GOOD'),value('BAD-PHONE',{contact_phone:''}),value('BAD-ZONE',{destination_region:'Not configured'}),value('BAD-WEIGHT',{estimated_weight_kg:'0'}),value('DUP'),value('dup')]);
   assert.equal(bad.can_import,false);assert.equal(bad.preview_id,null);assert.ok(bad.rows.slice(1).every(r=>r.errors.length));
   assert.equal(await total('delivery_requests'),n);assert.equal(await total('delivery_approval_instances'),0);assert.equal(await total('delivery_localities'),localities);assert.equal(await total('delivery_request_imports'),0);
   first=await upload('SALES',[value('FIRST-A'),value('FIRST-B',{delivery_type:'PROJECT',departure:'',project_site_name:'Synthetic import site',project_access_start:'2036-03-02 08:00',project_access_end:'2036-03-02 18:00'})]);assert.equal(first.can_import,true);assert.equal(await total('delivery_requests'),n);assert.equal(await total('delivery_localities'),localities);
   assert.equal(first.rows[0].estimate,'120.00');assert.equal(first.rows[0].zone,'South');assert.deepEqual(first.rows[0].request.po_numbers,['PO-A','PO-B']);assert.ok(first.rows[0].request.delivery_address.includes('\n'));
  });
  await t.test('preview and import history are owner-bound, including other users with the same role',async()=>{
   for(const role of ['OTHER_SALES','PROCUREMENT','PRODUCT']){await call(role,`/${first.preview_id}`,undefined,404);await call(role,`/${first.preview_id}/confirm`,{},404);assert.deepEqual(await call(role),[]);}
   await call('SALES',`/${first.preview_id}/confirm`,{requested_by:users.MANAGEMENT},400);
   const preview=await call('SALES',`/${first.preview_id}`);assert.equal(preview.can_import,true);
  });
  await t.test('confirmation uses real workflows/costs and creates every request in one transaction; retry returns original receipt',async()=>{
   const done=await call('SALES',`/${first.preview_id}/confirm`,{});assert.equal(done.receipt.length,2);assert.ok(done.receipt.every(r=>r.status==='PENDING'));assert.equal(done.replayed,false);
   const requests=(await db.query('SELECT * FROM delivery_requests ORDER BY id')).rows;assert.equal(requests.length,2);assert.ok(requests.every(r=>r.requested_by===users.SALES&&r.priority_review_required&&r.packages.length===0));assert.equal(requests[0].estimated_cost_rm,'120.00');assert.equal(requests[1].estimated_cost_rm,'320.00');
   assert.equal(await total('delivery_approval_instances'),2);assert.ok(await total('delivery_approval_instance_steps')>=2);assert.equal(await total('delivery_schedules'),0);
   assert.equal((await db.query("SELECT count(*)::int AS n FROM delivery_localities WHERE name='Synthetic import locality' AND destination_region='Johor'")).rows[0].n,1);
   const again=await call('SALES',`/${first.preview_id}/confirm`,{});assert.equal(again.replayed,true);assert.deepEqual(again.receipt,done.receipt);assert.equal(await total('delivery_requests'),2);
   assert.equal((await db.query("SELECT count(*)::int AS n FROM configuration_audit_records WHERE entity_type='request_import'")).rows[0].n,1);
   const dup=await upload('SALES',[value(' first-a '),value('UNUSED')]);assert.equal(dup.can_import,false);assert.match(dup.rows[0].errors[0],/already imported/);
  });
  await t.test('similar deliveries only warn; per-account references allow legitimate split requests',async()=>{
   const preview=await upload('SALES',[value('SIMILAR-A'),value('SIMILAR-B')]);assert.equal(preview.can_import,true);assert.ok(preview.rows.every(r=>r.warnings.length));await call('SALES',`/${preview.preview_id}/confirm`,{});
   for(const role of ['PROCUREMENT','PRODUCT']){const own=await upload(role,[value('FIRST-A')]);assert.equal(own.can_import,true);assert.equal(own.rows[0].warnings.length,0);const done=await call(role,`/${own.preview_id}/confirm`,{});assert.equal((await db.query('SELECT requested_by FROM delivery_requests WHERE id=$1',[done.receipt[0].request_id])).rows[0].requested_by,users[role]);}
  });
  await t.test('concurrent repeated confirmation and overlapping previews cannot double-import any reference',async()=>{
   const p=await upload('SALES',[value('RACE-SAME')]);const n=await total('delivery_requests');
   const both=await Promise.all([call('SALES',`/${p.preview_id}/confirm`,{}),call('SALES',`/${p.preview_id}/confirm`,{})]);assert.deepEqual(both.map(r=>r.replayed).sort(),[false,true]);assert.equal(await total('delivery_requests'),n+1);
   const a=await upload('SALES',[value('RACE-OVERLAP'),value('ONLY-A')]),b=await upload('SALES',[value('RACE-OVERLAP'),value('ONLY-B')]);
   const res=await Promise.all([a,b].map(p=>fetch(base+`/${p.preview_id}/confirm`,{method:'POST',headers:{Authorization:`Bearer ${tokens.SALES}`,'Content-Type':'application/json'},body:'{}'})));
   assert.deepEqual(res.map(r=>r.status).sort(),[200,409]);assert.equal(await total('delivery_requests'),n+3);
  });
  await t.test('pricing/mapping/policy changes and role changes invalidate previews without creating requests',async()=>{
   const n=await total('delivery_requests'),p=await upload('SALES',[value('RULE-CHANGE')]);
   await db.query("UPDATE delivery_pricing SET base_cost_rm=101 WHERE delivery_type='NORMAL'");await call('SALES',`/${p.preview_id}/confirm`,{},409);assert.equal(await total('delivery_requests'),n);
   const map=await upload('SALES',[value('MAP-CHANGE')]);await db.query("UPDATE delivery_regions SET delivery_zone='Changed South' WHERE name='Johor'");await call('SALES',`/${map.preview_id}/confirm`,{},409);await db.query("UPDATE delivery_regions SET delivery_zone='South' WHERE name='Johor'");
   const role=await upload('OTHER_SALES',[value('ROLE-CHANGE')]);await db.query("UPDATE app_users SET role='ADMIN' WHERE id=$1",[users.OTHER_SALES]);await call('OTHER_SALES',`/${role.preview_id}/confirm`,{},403);await db.query("UPDATE app_users SET role='SALES' WHERE id=$1",[users.OTHER_SALES]);
   await db.query(`INSERT INTO business_policy_rules(rule_name,conditions,actions,priority,is_active) VALUES('Import synthetic rejection','{}','{"type":"REJECT","message":"Synthetic policy"}',1,TRUE)`);
   const invalid=await upload('SALES',[value('POLICY-REJECT')]);assert.equal(invalid.can_import,false);assert.match(invalid.rows[0].errors[0],/Synthetic policy/);await db.query("UPDATE business_policy_rules SET is_active=FALSE WHERE rule_name='Import synthetic rejection'");assert.equal(await total('delivery_requests'),n);
  });
  await t.test('late failure and audit failure roll back all rows, approvals, references and locality learning',async()=>{
   const p=await upload('SALES',[value('ROLLBACK-A',{delivery_locality:'Rollback locality'}),value('ROLLBACK-B',{customer_name:'Fail last',delivery_locality:'Rollback locality'})]);
   const n=await total('delivery_requests'),approvals=await total('delivery_approval_instances'),refs=await total('delivery_request_import_rows');
   await db.query("CREATE FUNCTION fail_import_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.customer_name='Fail last' THEN RAISE EXCEPTION 'synthetic last row failure'; END IF; RETURN NEW; END $$");await db.query('CREATE TRIGGER fail_import_insert BEFORE INSERT ON delivery_requests FOR EACH ROW EXECUTE FUNCTION fail_import_insert()');
   await call('SALES',`/${p.preview_id}/confirm`,{},500);assert.equal(await total('delivery_requests'),n);assert.equal(await total('delivery_approval_instances'),approvals);assert.equal(await total('delivery_request_import_rows'),refs);assert.equal((await db.query("SELECT count(*)::int AS n FROM delivery_localities WHERE name='Rollback locality'")).rows[0].n,0);await db.query('DROP TRIGGER fail_import_insert ON delivery_requests');
   await db.query("CREATE FUNCTION fail_import_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.entity_type='request_import' THEN RAISE EXCEPTION 'synthetic audit failure'; END IF; RETURN NEW; END $$");await db.query('CREATE TRIGGER fail_import_audit BEFORE INSERT ON configuration_audit_records FOR EACH ROW EXECUTE FUNCTION fail_import_audit()');await call('SALES',`/${p.preview_id}/confirm`,{},500);assert.equal(await total('delivery_requests'),n);assert.equal(await total('delivery_request_import_rows'),refs);await db.query('DROP TRIGGER fail_import_audit ON configuration_audit_records');
   assert.equal((await call('SALES',`/${p.preview_id}`)).can_import,true);await call('SALES',`/${p.preview_id}/confirm`,{});
  });
  await t.test('expired previews reject confirmation; completed receipts remain recoverable after expiry',async()=>{
   const p=await upload('SALES',[value('EXPIRED')]);await db.query("UPDATE delivery_request_imports SET created_at=NOW()-INTERVAL '2 hours',expires_at=NOW()-INTERVAL '1 hour' WHERE id=ANY($1::uuid[])",[[p.preview_id,first.preview_id]]);
   await call('SALES',`/${p.preview_id}/confirm`,{},409);assert.equal((await call('SALES',`/${p.preview_id}`)).can_import,false);assert.equal((await call('SALES',`/${first.preview_id}/confirm`,{})).replayed,true);
  });
  await t.test('real XLSX accepts plain values/dates and rejects formulas, numeric phones and extra sheets',async()=>{
   const template=await fetch(base+'/template?format=xlsx',{headers:{Authorization:`Bearer ${tokens.SALES}`}}),book=new ExcelJS.Workbook();await book.xlsx.load(Buffer.from(await template.arrayBuffer()));const sheet=book.worksheets[0],r=value('XLSX-ONE');sheet.addRow(importColumns.map(([k])=>r[k]));sheet.getCell('I2').value=new Date('2036-03-02T00:00:00Z');sheet.getCell('I2').numFmt='yyyy-mm-dd';
   const p=await upload('SALES',[],200,'orders.xlsx',Buffer.from(await book.xlsx.writeBuffer()));assert.equal(p.can_import,true);await call('SALES',`/${p.preview_id}/confirm`,{});
   sheet.getCell('B2').value={formula:'1+1',result:2};let bad=await upload('SALES',[],200,'formula.xlsx',Buffer.from(await book.xlsx.writeBuffer()));assert.equal(bad.can_import,false);
   sheet.getCell('B2').value='SO-PLAIN';sheet.getCell('G2').value=123456789;bad=await upload('SALES',[],200,'phone.xlsx',Buffer.from(await book.xlsx.writeBuffer()));assert.equal(bad.can_import,false);assert.match(bad.rows[0].errors[0],/phone must be text/);
   book.addWorksheet('Hidden extra');await upload('SALES',[],422,'sheets.xlsx',Buffer.from(await book.xlsx.writeBuffer()));
  });
  await t.test('a complete 200-row file imports atomically at the supported upper boundary',async()=>{
   const n=await total('delivery_requests'),rows=Array.from({length:200},(_,i)=>value('BOUNDARY-'+i,{customer_name:'Boundary '+i}));
   const p=await upload('SALES',rows);assert.equal(p.can_import,true);assert.equal(p.rows.length,200);
   const done=await call('SALES',`/${p.preview_id}/confirm`,{});assert.equal(done.receipt.length,200);assert.equal(done.receipt.at(-1).row,201);assert.equal(await total('delivery_requests'),n+200);
  });
  await t.test('malformed files, unknown types, invalid UTF-8 and oversized files/rows fail safely',async()=>{
   await upload('SALES',[],422,'bad.xlsx',Buffer.from('not zip'));
   await upload('SALES',[],400,'file.xls',Buffer.from('legacy'));
   await upload('SALES',[],422,'bad.csv',Buffer.from([0xff,0xfe,0xff]));
   await upload('SALES',[],422,'bad.csv',Buffer.from('"unfinished'));
   await upload('SALES',Array.from({length:201},(_,i)=>value('LIMIT-'+i)),422);
   await upload('SALES',[],413,'big.csv',Buffer.alloc(IMPORT_BYTES+1,65));
   const book=new ExcelJS.Workbook(),sheet=book.addWorksheet('Requests');sheet.addRow(importColumns.map(([k])=>k));sheet.addRow(importColumns.map(([k])=>value('ZIP-LIMIT')[k]));
   const oversized=Buffer.from(await book.xlsx.writeBuffer()),central=oversized.indexOf(Buffer.from([0x50,0x4b,0x01,0x02]));oversized.writeUInt32LE(9*1024*1024,central+24);await upload('SALES',[],422,'expanded.xlsx',oversized);
  });

  await t.test('Project imports require site/access/PIC, while legacy 15-column Normal templates still work',async()=>{
   const n=await total('delivery_requests');const missing=await upload('SALES',[value('SITE-MISSING',{delivery_type:'PROJECT',departure:''})]);assert.equal(missing.can_import,false);assert.equal(await total('delivery_requests'),n);
   const project=value('SITE-VALID',{delivery_type:'PROJECT',departure:'',project_site_name:'Synthetic imported venue',project_access_start:'2036-03-02 08:00',project_access_end:'2036-03-02 18:00',requested_manpower:'3',requested_equipment:'Tail lift requested'});
   const noPic=await upload('SALES',[{...project,import_reference:'SITE-NOPIC',contact_name:''}]);assert.equal(noPic.can_import,false);
   const reversed=await upload('SALES',[{...project,project_access_end:'2036-03-02 07:00'}]);assert.equal(reversed.can_import,false);
   const normalExtra=await upload('SALES',[value('NORMAL-EXTRA',{project_site_name:'Not appropriate'})]);assert.equal(normalExtra.can_import,false);
   const preview=await upload('SALES',[project]);assert.equal(preview.can_import,true);const done=await call('SALES',`/${preview.preview_id}/confirm`,{}),stored=(await db.query('SELECT project_details,customer_contact_name FROM delivery_requests WHERE id=$1',[done.receipt[0].request_id])).rows[0];assert.equal(stored.project_details.site_name,project.project_site_name);assert.equal(stored.project_details.requested_manpower,3);assert.equal(stored.project_details.access_start,'2036-03-02T00:00:00.000Z');assert.equal(stored.customer_contact_name,project.contact_name);
   const cols=importColumns.slice(0,15).map(([key])=>key),row=value('LEGACY-NORMAL');const old=Buffer.from([cols.join(','),cols.map(key=>'"'+String(row[key]).replaceAll('"','""')+'"').join(',')].join('\r\n'));const legacy=await upload('SALES',[],200,'legacy.csv',old);assert.equal(legacy.can_import,true);await call('SALES',`/${legacy.preview_id}/confirm`,{});
  });
 } finally {if(server){server.closeAllConnections?.();await new Promise(r=>server.close(r));}if(db)await db.end();await pool.end();}
});
