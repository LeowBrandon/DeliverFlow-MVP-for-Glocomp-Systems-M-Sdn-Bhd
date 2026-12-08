import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {readdir,readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import pg from 'pg';
import pool from '../src/config/db.js';
import {createApp} from '../server.js';
import {createDemoApp,demoRoles} from '../src/services/demoAccess.js';
import {hashToken} from '../src/auth.js';
import {Script} from 'node:vm';

const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a/HsAAAAASUVORK5CYII=','base64');
test('POD integration: actual page, demo entry, CSP, media, decisions and replay',{timeout:60000},async t=>{
 const schema=`df_demo_${Date.now()}_${randomBytes(4).toString('hex')}`;
 let db,server,demo;
 try {
  await pool.query(`CREATE SCHEMA ${schema}`);
  console.log(`POD test schema retained: ${schema}`);
  db=new pg.Pool({...pool.options,password:pool.options.password,options:`-c search_path=${schema}`,max:10});
  const directory=new URL('../../database/migrations/',import.meta.url);
  for(const name of (await readdir(directory)).filter(n=>/^\d{3}_.+\.sql$/.test(n)).sort()) await db.query(await readFile(new URL(name,directory),'utf8'));
  await db.query(await readFile(new URL('../../database/seeds/001_demo_approval_workflows.sql',import.meta.url),'utf8'));
  const recipients=[],tokens={};
  for(let i=0;i<2;i++) {
   const users={};
   for(const role of demoRoles) {
    users[role]=(await db.query('INSERT INTO app_users(full_name,email,role) VALUES($1,$2,$3) RETURNING id',[`POD ${i} ${role}`,`pod${i}.${role}@test.invalid`,role])).rows[0].id;
    if(i===0) {tokens[role]=randomBytes(32).toString('hex');await db.query("INSERT INTO api_access_tokens(user_id,token_hash,expires_at) VALUES($1,$2,NOW()+INTERVAL '1 hour')",[users[role],hashToken(tokens[role])]);}
   }
   recipients.push({email:`reviewer${i}@test.invalid`,key:randomBytes(16).toString('hex'),users});
  }
  await db.query("INSERT INTO delivery_pricing(delivery_type,base_cost_rm,per_kg_rm,updated_by) VALUES('NORMAL',300,0,$1),('PROJECT',300,0,$1)",[recipients[0].users.MANAGEMENT]);
  const expiresAt=new Date(Date.now()+3600000);
  server=createApp(db).listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
  demo=createDemoApp({db,recipients,expiresAt,distPath:fileURLToPath(new URL('../../frontend/dist/',import.meta.url))}).listen(0,'127.0.0.1');await new Promise(r=>demo.once('listening',r));
  const root=`http://127.0.0.1:${server.address().port}`,demoRoot=`http://127.0.0.1:${demo.address().port}`;
  async function call(base,path,{role,body,bytes,method,headers={}}={},expected=200) {
   const response=await fetch(base+path,{method:method ?? (body!==undefined || bytes?'POST':'GET'),headers:{...(role?{Authorization:`Bearer ${tokens[role]}`} : {}),...(bytes?{'Content-Type':'application/octet-stream'}:body!==undefined?{'Content-Type':'application/json'}:{}),...headers},...(bytes?{body:bytes}:body!==undefined?{body:JSON.stringify(body)}:{}),redirect:'manual'});
   assert.equal(response.status,expected,`${method ?? 'request'} ${path.replace(/[a-f0-9]{64}/g,'[secret]')}`);return response;
  }
  async function login(index) {
   const r=await call(demoRoot,'/demo/login',{body:{email:recipients[index].email,key:recipients[index].key},headers:{Origin:demoRoot}});
   const cookie=r.headers.get('set-cookie').split(';')[0];
   const html=await (await call(demoRoot,'/demo',{headers:{Cookie:cookie}})).text();
   return {Cookie:cookie,Origin:demoRoot,'X-Demo-CSRF':/const csrf="([a-f0-9]+)"/.exec(html)[1]};
  }
  const session=await login(0),second=await login(1);
  async function driver(headers=session) {
   const selected=await (await call(demoRoot,'/demo/role',{body:{role:'DRIVER'},headers})).json();
   assert.match(selected.redirect,/^\/pod\/[a-f0-9]{64}$/);
   return selected.redirect.split('/').at(-1);
  }
  const data=async secret=>(await (await call(root,`/api/pod/${secret}`)).json()).delivery;
  let secret,delivery;
  await t.test('Driver role opens only its own delivery and does not reset completed records',async()=>{
   await call(demoRoot,'/demo/role',{body:{role:'DRIVER',schedule_id:'1'},headers:session},400);
   secret=await driver();delivery=await data(secret);
   const row=(await db.query('SELECT driver_id FROM delivery_schedules WHERE id=$1',[delivery.schedule_id])).rows[0];
   assert.equal(row.driver_id,recipients[0].users.DRIVER);
   const again=await driver();assert.equal(again,secret);
   const other=await driver(second);assert.notEqual(other,secret);
   assert.equal((await db.query('SELECT driver_id FROM delivery_schedules WHERE id=$1',[(await data(other)).schedule_id])).rows[0].driver_id,recipients[1].users.DRIVER);
   const link=(await db.query('SELECT expires_at,token_hash FROM pod_links WHERE token_hash=$1',[hashToken(secret)])).rows[0];
   assert.ok(+new Date(link.expires_at)<=+expiresAt);assert.notEqual(link.token_hash,secret);
  });
  await t.test('normal and demo HTML use the exact response nonce; data has a single API prefix',async()=>{
   for(const base of [root,demoRoot]) {
    const r=await call(base,`/pod/${secret}`),csp=r.headers.get('content-security-policy'),html=await r.text();
    const nonce=/script-src[^;]*'nonce-([^']+)'/.exec(csp)[1];
    assert.ok(html.includes(`<script nonce="${nonce}">`));assert.ok(html.includes(`<style nonce="${nonce}">`));assert.equal(csp.includes('unsafe-inline'),false);
    assert.ok(html.includes("const PATH='/api/pod/'"));assert.equal(r.headers.get('referrer-policy'),'no-referrer');
    // Compile the actual rendered inline script, including interpolated data.
    new Script(/<script nonce="[^"]+">([\s\S]*?)<\/script>/.exec(html)[1]);
   }
   await call(root,`/api/api/pod/${secret}`,{role:'LOGISTICS'},404);
   const invalid=await call(demoRoot,'/pod/not-a-secret',{},410),html=await invalid.text();
   const nonce=/style-src[^;]*'nonce-([^']+)'/.exec(invalid.headers.get('content-security-policy'))[1];assert.ok(html.includes(`<style nonce="${nonce}">`));
   const r=await call(root,`/pod/${secret}`);assert.notEqual(/nonce="([^"]+)"/.exec(await r.text())[1],/nonce="([^"]+)"/.exec(await (await call(root,`/pod/${secret}`)).text())[1]);
  });
  await t.test('upload validates media and staff viewing requires bearer role authorization',async()=>{
   await call(demoRoot,`/api/pod/${secret}/photos`,{bytes:Buffer.from('not media')},415);
   await call(demoRoot,`/api/pod/${secret}/videos`,{bytes:png},415);
   const large=Buffer.alloc(10*1024*1024+1);png.copy(large);
   await call(demoRoot,`/api/pod/${secret}/photos`,{bytes:large},413);
   const photo=await (await call(demoRoot,`/api/pod/${secret}/photos`,{bytes:png},201)).json();
   assert.equal(photo.media_kind,'PHOTO');assert.equal(Object.hasOwn(photo,'storage_ref'),false);
   const row=(await db.query('SELECT pod_submission_id,schedule_id FROM pod_photos WHERE id=$1',[photo.id])).rows[0];assert.equal(row.pod_submission_id,null);assert.equal(row.schedule_id,delivery.schedule_id);
   await call(root,`/api/pod-media/${photo.id}`,{},401);
   for(const role of ['SALES','PROCUREMENT','PRODUCT','DRIVER']) await call(root,`/api/pod-media/${photo.id}`,{role},403);
   for(const role of ['LOGISTICS','MANAGEMENT','ADMIN']) {
    const r=await call(root,`/api/pod-media/${photo.id}`,{role});assert.equal(r.headers.get('content-type'),'image/png');assert.deepEqual(Buffer.from(await r.arrayBuffer()),png);
   }
   const files=await (await call(root,`/api/schedules/${delivery.schedule_id}/media`,{role:'LOGISTICS'})).json();assert.equal(files.length,1);assert.equal(Object.hasOwn(files[0],'storage_ref'),false);
  });
  await t.test('concurrent uploads cannot exceed the per-schedule file limit',async()=>{
   const results=await Promise.all(Array.from({length:6},()=>fetch(`${root}/api/pod/${secret}/photos`,{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:png})));
   assert.equal(results.filter(r=>r.status===201).length,4);assert.equal(results.filter(r=>r.status===409).length,2);
   assert.equal((await db.query('SELECT count(*) FROM pod_photos WHERE schedule_id=$1',[delivery.schedule_id])).rows[0].count,'5');
  });
  await t.test('PWA assets have valid paths, icons and a non-secret launch page',async()=>{
   for(const base of [root,demoRoot]) {
    const manifest=await (await call(base,'/pod/app.webmanifest')).json();
    assert.equal(manifest.start_url,'/pod/');assert.equal(manifest.scope,'/pod/');
    for(const icon of manifest.icons){
     const r=await call(base,icon.src),bytes=Buffer.from(await r.arrayBuffer());
     assert.match(r.headers.get('content-type'),/^image\/png/);assert.deepEqual(bytes.subarray(0,8),png.subarray(0,8));
     const size=Number(icon.sizes.split('x')[0]);assert.equal(bytes.readUInt32BE(16),size);assert.equal(bytes.readUInt32BE(20),size);
    }
    const sw=await (await call(base,'/pod/sw.js')).text();
    assert.ok(sw.includes("const ASSETS=['/pod/app.webmanifest'"));
    assert.ok(sw.includes("key.startsWith('deliverflow-driver-public-')"));
    assert.match(await (await call(base,'/pod/')).text(),/Open the delivery link sent by Logistics/);
   }
  });
  await t.test('driver removes only pending own evidence and can attach a replacement',async()=>{
   const before=(await db.query('SELECT id,storage_ref FROM pod_photos WHERE schedule_id=$1 ORDER BY id',[delivery.schedule_id])).rows;
   const other=await driver(second);
   await call(root,`/api/pod/${other}/photos/${before[0].id}`,{method:'DELETE'},404);
   await call(demoRoot,`/api/pod/${secret}/photos/${before[0].id}`,{method:'DELETE'});
   assert.equal((await db.query('SELECT count(*) FROM pod_photos WHERE id=$1',[before[0].id])).rows[0].count,'0');
   await call(root,`/api/pod/${secret}/photos/${before[0].id}`,{method:'DELETE'},404);
   await call(root,`/api/pod/${secret}/photos`,{bytes:png},201);
  });
  await t.test('completion binds uploads, consumes the link and a repeated demo uses a fresh attempt',async()=>{
   await call(root,`/api/pod/${secret}/submit`,{body:{outcome:'COMPLETED',driver_id:999}},400);
   const done=await (await call(demoRoot,`/api/pod/${secret}/submit`,{body:{outcome:'COMPLETED',recipient_name:'Synthetic recipient',latitude:3.123456,longitude:101.123456,gps_accuracy_m:12.34}})).json();
   const files=(await db.query('SELECT pod_submission_id FROM pod_photos WHERE schedule_id=$1',[delivery.schedule_id])).rows;assert.ok(files.every(f=>f.pod_submission_id===done.submission_id));
   const evidence=(await db.query('SELECT id FROM pod_photos WHERE schedule_id=$1 LIMIT 1',[delivery.schedule_id])).rows[0];
   await call(root,`/api/pod/${secret}/photos/${evidence.id}`,{method:'DELETE'},404);
   await call(root,`/api/pod-media/${evidence.id}`,{role:'LOGISTICS'});
   await call(root,`/api/pod/${secret}/submit`,{body:{outcome:'COMPLETED'}},404);await call(root,`/pod/${secret}`,{},410);
   const next=await driver();assert.notEqual(next,secret);assert.notEqual((await data(next)).schedule_id,delivery.schedule_id);
   assert.equal((await db.query('SELECT status FROM delivery_schedules WHERE id=$1',[delivery.schedule_id])).rows[0].status,'COMPLETED');
   secret=next;delivery=await data(next);
  });
  await t.test('failed attempt needs a reason and remains approved for Logistics follow-up',async()=>{
   await call(root,`/api/pod/${secret}/submit`,{body:{outcome:'CANCELLED'}},400);
   const reason=(await db.query("SELECT id FROM delivery_failure_reasons WHERE code='OTHER'")).rows[0];
   await call(root,`/api/pod/${secret}/submit`,{body:{outcome:'CANCELLED',failure_reason_id:reason.id}},400);
   await call(root,`/api/pod/${secret}/submit`,{body:{outcome:'CANCELLED',failure_reason_id:reason.id,notes:'Synthetic closed premises'}});
   assert.equal((await db.query('SELECT status FROM delivery_requests WHERE id=$1',[delivery.request_id])).rows[0].status,'APPROVED');
   assert.equal((await db.query('SELECT outcome FROM pod_submissions WHERE schedule_id=$1',[delivery.schedule_id])).rows[0].outcome,'CANCELLED');
  });
  await t.test('upload and submission races never leave a successful upload unbound',async()=>{
   secret=await driver();delivery=await data(secret);
   await call(root,`/api/pod/${secret}/photos`,{bytes:png},201);
   const [upload,closed]=await Promise.all([fetch(`${root}/api/pod/${secret}/photos`,{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:png}),fetch(`${root}/api/pod/${secret}/submit`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({outcome:'COMPLETED'})})]);
   assert.equal(closed.status,200);assert.ok([201,404].includes(upload.status));
   assert.equal((await db.query('SELECT count(*) FROM pod_photos WHERE schedule_id=$1 AND pod_submission_id IS NULL',[delivery.schedule_id])).rows[0].count,'0');
  });
  await t.test('removal racing final submission never deletes committed evidence',async()=>{
   secret=await driver();delivery=await data(secret);
   const photo=await (await call(root,`/api/pod/${secret}/photos`,{bytes:png},201)).json();
   const [removed,closed]=await Promise.all([
    fetch(`${root}/api/pod/${secret}/photos/${photo.id}`,{method:'DELETE'}),
    fetch(`${root}/api/pod/${secret}/submit`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({outcome:'COMPLETED'})})]);
   assert.ok([200,422].includes(closed.status));assert.ok([200,404].includes(removed.status));
   const remaining=(await db.query('SELECT pod_submission_id FROM pod_photos WHERE id=$1',[photo.id])).rows;
   if(removed.status===200) assert.equal(remaining.length,0);
   else {assert.equal(remaining.length,1);assert.ok(remaining[0].pod_submission_id);await call(root,`/api/pod-media/${photo.id}`,{role:'LOGISTICS'});}
   await call(root,`/api/pod/${secret}/photos/${photo.id}`,{method:'DELETE'},404);
   if(closed.status===422){await call(root,`/api/pod/${secret}/photos`,{bytes:png},201);await call(root,`/api/pod/${secret}/submit`,{body:{outcome:'COMPLETED'}});}
  });
  await t.test('revoked and disabled-driver links cannot load pages or receive uploads',async()=>{
   secret=await driver();delivery=await data(secret);
   await call(root,`/api/schedules/${delivery.schedule_id}/pod-link`,{method:'DELETE',role:'LOGISTICS'});
   await call(root,`/pod/${secret}`,{},410);await call(root,`/api/pod/${secret}/photos`,{bytes:png},404);
   secret=await driver();await db.query('UPDATE app_users SET is_active=FALSE WHERE id=$1',[recipients[0].users.DRIVER]);
   await call(root,`/api/pod/${secret}`,{},404);await call(root,`/pod/${secret}`,{},410);
  });
 } finally {for(const app of [server,demo]) if(app) await new Promise(r=>app.close(r));if(db) await db.end();await pool.end();}
});
