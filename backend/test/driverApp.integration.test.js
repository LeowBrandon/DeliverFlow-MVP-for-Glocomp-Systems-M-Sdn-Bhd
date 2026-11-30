import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {Script} from 'node:vm';
import pg from 'pg';
import pool from '../src/config/db.js';
import {createApp} from '../server.js';
import {createDemoApp} from '../src/services/demoAccess.js';
import {hashToken} from '../src/auth.js';
import {readSession} from '../src/services/driverLogin.js';
import {submitPodForSchedule} from '../src/services/podSubmission.js';
import {png} from './helpers/podEvidence.js';

test('Driver app: sessions, protected pages, shared POD transactions and required photos',{timeout:90000},async t=>{
 const schema=`df_demo_${Date.now()}_${randomBytes(4).toString('hex')}`;let db,server,demo;
 const originalBase=process.env.PUBLIC_BASE_URL;
 try {
  await pool.query(`CREATE SCHEMA ${schema}`);console.log('Driver app test schema retained:',schema);
  db=new pg.Pool({...pool.options,password:pool.options.password,options:`-c search_path=${schema}`,max:10});
  const dir=new URL('../../database/migrations/',import.meta.url);
  for(const file of (await readdir(dir)).filter(f=>/^\d{3}_.*\.sql$/.test(f)).sort())await db.query(await readFile(new URL(file,dir),'utf8'));
  const users={},tokens={};
  for(const role of ['SALES','PROCUREMENT','PRODUCT','LOGISTICS','MANAGEMENT','ADMIN','DRIVER']){
   users[role]=(await db.query('INSERT INTO app_users(full_name,email,role) VALUES($1,$2,$1) RETURNING id',[role,`${role}@driver-app.test.invalid`])).rows[0].id;
   tokens[role]=randomBytes(32).toString('hex');await db.query("INSERT INTO api_access_tokens(user_id,token_hash,expires_at) VALUES($1,$2,NOW()+INTERVAL '1 hour')",[users[role],hashToken(tokens[role])]);
  }
  const other=(await db.query("INSERT INTO app_users(full_name,email,role) VALUES('Other driver','other@driver-app.test.invalid','DRIVER') RETURNING id")).rows[0].id;
  for(const driver of [users.DRIVER,other])await db.query("INSERT INTO driver_contacts(driver_id,phone_e164,updated_by) VALUES($1,$2,$3)",[driver,'+6000000'+String(driver).padStart(4,'0'),users.LOGISTICS]);
  server=createApp(db).listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const root=`http://127.0.0.1:${server.address().port}`;process.env.PUBLIC_BASE_URL=root;
  const demoKey=randomBytes(16).toString('hex');
  demo=createDemoApp({db,driverApp:true,recipients:[{email:'driver-review@test.invalid',key:demoKey,users}],expiresAt:new Date(Date.now()+3600000),distPath:new URL('../../frontend/dist/',import.meta.url).pathname.replace(/^\/([A-Za-z]:)/,'$1')}).listen(0,'127.0.0.1');await new Promise(r=>demo.once('listening',r));
  const demoRoot=`http://127.0.0.1:${demo.address().port}`;
  async function request(path,{role,cookie,method='GET',body,bytes,origin=root,custom=true}={},expected=200){
   const headers={...(role?{Authorization:`Bearer ${tokens[role]}`} : {}),...(cookie?{Cookie:cookie}:{}),...(body?{'Content-Type':'application/json'}:{}),...(bytes?{'Content-Type':'application/octet-stream'}:{})};
   if(method!=='GET'){if(origin!==null)headers.Origin=origin;if(custom)headers['X-Requested-With']='driver-app';}
   const r=await fetch(root+path,{method,headers,body:bytes??(body?JSON.stringify(body):undefined),redirect:'manual'});
   assert.equal(r.status,expected,`${method} ${path.replace(/[a-f0-9]{64}/g,'[secret]')}`);return r;
  }
  const j=async(...args)=>(await request(...args)).json();
  const issue=(driver=users.DRIVER,role='LOGISTICS')=>j(`/api/drivers/${driver}/login-link`,{role,method:'POST'},201);
  async function login(driver=users.DRIVER){const link=await issue(driver),r=await request(new URL(link.url).pathname,{},302);return r.headers.get('set-cookie').split(';')[0];}
  let cookie,cookieB,serial=0;
  async function fixture(driver=users.DRIVER,offset=1,status='PLANNED',batch=false){
   const n=++serial;
   const r=(await db.query(`INSERT INTO delivery_requests(requested_by,customer_name,delivery_address,delivery_type,requested_date,status,shipment_weight_kg,so_number,po_number,requires_batch_plan,priority_review_required)
    VALUES($1,$2,'Synthetic address','PROJECT',CURRENT_DATE,'APPROVED',10,$3,$4,$5,FALSE) RETURNING id`,[users.SALES,'Driver app <test> '+n,'SO-DRIVER-'+n,'PO-DRIVER-'+n,batch])).rows[0];
   const vehicle=(await db.query("INSERT INTO vehicles(plate_number,vehicle_type,max_load_kg) VALUES($1,'VAN',1000) RETURNING id",['APP-'+n])).rows[0];
   const b=batch?(await db.query(`INSERT INTO delivery_batches(delivery_request_id,batch_number,do_number,weight_kg,packages,requested_date,created_by) VALUES($1,1,$2,2,'[{"unit":"BX","quantity":2,"gross_weight_kg":1}]',CURRENT_DATE,$3) RETURNING id`,[r.id,'DO-DRIVER-'+n,users.LOGISTICS])).rows[0]:null;
   const s=(await db.query(`INSERT INTO delivery_schedules(delivery_request_id,vehicle_id,driver_id,scheduled_start,scheduled_end,status,batch_id)
    VALUES($1,$2,$3,(((clock_timestamp() AT TIME ZONE 'Asia/Kuala_Lumpur')::date+$4::int)+TIME '10:00') AT TIME ZONE 'Asia/Kuala_Lumpur',(((clock_timestamp() AT TIME ZONE 'Asia/Kuala_Lumpur')::date+$4::int)+TIME '12:00') AT TIME ZONE 'Asia/Kuala_Lumpur',$5,$6) RETURNING *`,[r.id,vehicle.id,driver,offset,status,b?.id??null])).rows[0];
   const secret=randomBytes(32).toString('hex');await db.query("INSERT INTO pod_links(schedule_id,token_hash,expires_at,created_by) VALUES($1,$2,NOW()+INTERVAL '1 hour',$3)",[s.id,hashToken(secret),users.LOGISTICS]);
   return {r,s,secret,b};
  }
  const api=f=>`/api/driver/deliveries/${f.s.id}`;
  const photo=(f,c=cookie)=>j(api(f)+'/media',{cookie:c,method:'POST',bytes:png},201);
  const complete=(f,c=cookie,expected=200)=>j(api(f)+'/submit',{cookie:c,method:'POST',body:{outcome:'COMPLETED',recipient_name:'Synthetic receiver'}},expected);

  await t.test('only operational roles issue links; no-phone drivers are blocked; links are hashed and single-use',async()=>{
   for(const role of [null,'SALES','PROCUREMENT','PRODUCT','DRIVER'])await request(`/api/drivers/${users.DRIVER}/login-link`,{role,method:'POST'},role?403:401);
   const missing=(await db.query("INSERT INTO app_users(full_name,email,role) VALUES('Missing contact','missing@driver-app.test.invalid','DRIVER') RETURNING id")).rows[0];
   await request(`/api/drivers/${missing.id}/login-link`,{role:'LOGISTICS',method:'POST'},422);
   const link=await issue(),path=new URL(link.url).pathname,secret=path.split('/').at(-1);
   const stored=(await db.query('SELECT token_hash FROM driver_login_links WHERE token_hash=$1',[hashToken(secret)])).rows[0];assert.ok(stored);assert.notEqual(stored.token_hash,secret);
   const redeemed=await request(path,{},302);assert.equal(redeemed.headers.get('location'),'/api/driver/app');
   const raw=redeemed.headers.get('set-cookie');assert.match(raw,/HttpOnly/);assert.match(raw,/SameSite=Strict/);assert.match(raw,/Path=\/api\/driver/);
   cookie=raw.split(';')[0];await request(path,{},404);cookieB=await login(other);
  });
  await t.test('cookie-only app and delivery page work with CSP and PWA assets; no staff bearer is required',async()=>{
   const f=await fixture(users.DRIVER,1,'PLANNED',true);
   for(const base of [root,demoRoot])for(const path of ['/api/driver/app',api(f)+'/page']){
    const res=await fetch(base+path,{headers:{Cookie:cookie}});assert.equal(res.status,200);
    const html=await res.text(),csp=res.headers.get('content-security-policy'),nonce=/nonce-([^']+)/.exec(csp)[1];
    assert.ok(html.includes(`<script nonce="${nonce}">`));assert.ok(html.includes(`<style nonce="${nonce}">`));assert.equal(csp.includes('unsafe-inline'),false);
    new Script(/<script nonce="[^"]+">([\s\S]*?)<\/script>/.exec(html)[1]);
    if(path.endsWith('/page')){assert.match(html,/SO-DRIVER-/);assert.match(html,/PO-DRIVER-/);assert.match(html,/DO-DRIVER-/);assert.match(html,/2 × BX/);assert.ok(!html.includes('Driver app <test>'));}
   }
   const manifest=await j('/api/driver/manifest.webmanifest');
   assert.equal(manifest.scope,'/api/driver/');
   assert.equal(manifest.start_url,'/api/driver/app');
   assert.deepEqual(manifest.icons.map(icon=>icon.sizes),['192x192','512x512']);
   for(const icon of manifest.icons){
    const res=await request(icon.src);
    assert.match(res.headers.get('content-type'),/^image\/png/);
    const img=Buffer.from(await res.arrayBuffer()),size=Number(icon.sizes.split('x')[0]);
    assert.equal(img.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
    assert.equal(img.readUInt32BE(16),size);
    assert.equal(img.readUInt32BE(20),size);
   }
   const sw=await (await request('/api/driver/sw.js')).text();assert.ok(!sw.includes('cache.put'));new Script(sw);
   await request(api(f)+'/page',{},401);await request(api(f)+'/page',{cookie:cookieB},404);
  });
  await t.test('Malaysia tabs preserve assignment boundaries, batch references and private-field filtering; legacy bearer list still works',async()=>{
   const today=await fixture(users.DRIVER,0),future=await fixture(users.DRIVER,2,'PLANNED',true),past=await fixture(users.DRIVER,-1),failed=await fixture(users.DRIVER,0,'CANCELLED');
   await fixture(other,0);
   const now=await j('/api/driver/deliveries?tab=today',{cookie}),upcoming=await j('/api/driver/deliveries?tab=upcoming',{cookie}),history=await j('/api/driver/deliveries?tab=history',{cookie});
   assert.ok(now.some(r=>r.schedule_id===today.s.id));assert.ok(!now.some(r=>r.schedule_id===failed.s.id));
   const batch=upcoming.find(r=>r.schedule_id===future.s.id);assert.equal(batch.shipment_weight_kg,'2.00');assert.ok(batch.so_number&&batch.po_number&&batch.do_number);
   for(const key of ['estimated_cost_rm','pricing_snapshot','policy_snapshot','storage_ref'])assert.ok(!(key in batch));
   assert.ok(history.some(r=>r.schedule_id===past.s.id));assert.ok(history.some(r=>r.schedule_id===failed.s.id));
   await request('/api/driver/deliveries?tab=unknown',{cookie},400);await request('/api/driver/deliveries',{role:'DRIVER'});
   await request(api(future)+'/pod',{cookie:cookieB},404);
  });
  await t.test('cookie writes reject cross-site requests and missing custom headers; forged ownership fails',async()=>{
   const f=await fixture();
   for(const options of [{origin:'https://untrusted.example'},{origin:null},{custom:false}])await request(api(f)+'/media',{cookie,method:'POST',bytes:png,...options},403);
   await request(api(f)+'/media',{cookie:cookieB,method:'POST',bytes:png},404);
   await request(api(f)+'/submit',{cookie,method:'POST',body:{outcome:'COMPLETED',driver_id:other}},400);
   await request('/api/driver/me',{cookie:'driver_session=%ZZ'},401);
  });
  await t.test('R054 rejects empty, video-only, deleted and other-delivery photos through session and WhatsApp routes',async()=>{
   const f=await fixture(),another=await fixture();await photo(another);
   const before=(await db.query('SELECT count(*) FROM pod_submissions')).rows[0].count;
   await complete(f,cookie,422);await request(`/api/pod/${f.secret}/submit`,{method:'POST',body:{outcome:'COMPLETED'}},422);
   const mp4=Buffer.concat([Buffer.from([0,0,0,24]),Buffer.from('ftypisom'),Buffer.alloc(32)]);
   await request(api(f)+'/media',{cookie,method:'POST',bytes:mp4},201);await complete(f,cookie,422);
   const uploaded=await photo(f);await request(api(f)+'/media/'+uploaded.id,{cookie,method:'DELETE'});await complete(f,cookie,422);
   assert.equal((await db.query('SELECT count(*) FROM pod_submissions')).rows[0].count,before);assert.equal((await db.query('SELECT status FROM delivery_schedules WHERE id=$1',[f.s.id])).rows[0].status,'PLANNED');
   assert.equal((await db.query('SELECT used_at FROM pod_links WHERE token_hash=$1',[hashToken(f.secret)])).rows[0].used_at,null);
  });
  await t.test('session completion shares evidence, immutable SO/PO/DO snapshots, notifications and closed history with magic links',async()=>{
   const f=await fixture(users.DRIVER,1,'PLANNED',true),uploaded=await photo(f);
   const view=await j(api(f)+'/pod',{cookie});assert.ok(view.media.some(m=>m.id===uploaded.id));assert.equal(JSON.stringify(view).includes('storage_ref'),false);
   const file=await request(api(f)+'/media/'+uploaded.id,{cookie});assert.ok(Buffer.from(await file.arrayBuffer()).equals(png));
   await request(api(f)+'/media/'+uploaded.id,{cookie:cookieB},404);
   const done=await complete(f);assert.equal(done.order_snapshot.do_number,'DO-DRIVER-'+serial);assert.equal(done.order_snapshot.weight_kg,'2.00');
   const notice=(await db.query('SELECT order_snapshot FROM completion_notifications WHERE pod_submission_id=$1',[done.submission_id])).rows[0];assert.equal(notice.order_snapshot.do_number,done.order_snapshot.do_number);
   await complete(f,cookie,409);await request(`/api/pod/${f.secret}/submit`,{method:'POST',body:{outcome:'COMPLETED'}},404);
   await request(api(f)+'/media/'+uploaded.id,{cookie,method:'DELETE'},409);
   const html=await (await request(api(f)+'/page',{cookie})).text();assert.match(html,/this attempt is closed/);assert.match(html,/DO-DRIVER-/);
  });
  await t.test('simultaneous cookie and WhatsApp submissions accept exactly one completed attempt',async()=>{
   const f=await fixture();await photo(f);
   const bodies={outcome:'COMPLETED'},responses=await Promise.all([
    fetch(root+api(f)+'/submit',{method:'POST',headers:{Cookie:cookie,Origin:root,'X-Requested-With':'driver-app','Content-Type':'application/json'},body:JSON.stringify(bodies)}),
    fetch(root+`/api/pod/${f.secret}/submit`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(bodies)})]);
   const statuses=responses.map(r=>r.status);assert.equal(statuses.filter(s=>s===200).length,1);assert.ok(statuses.every(s=>[200,404,409].includes(s)));
   assert.equal((await db.query('SELECT count(*) FROM pod_submissions WHERE schedule_id=$1',[f.s.id])).rows[0].count,'1');
   assert.equal((await db.query('SELECT count(*) FROM completion_notifications WHERE delivery_request_id=$1',[f.r.id])).rows[0].count,'1');
  });
  await t.test('ownership is rechecked inside the submission transaction, and failure attempts do not require a success photo',async()=>{
   const f=await fixture();await photo(f);
   const session=await readSession(db,cookie.split('=')[1]);await db.query('UPDATE delivery_schedules SET driver_id=$2 WHERE id=$1',[f.s.id,other]);
   await assert.rejects(submitPodForSchedule(db,f.s.id,session,{outcome:'COMPLETED'}),e=>e.status===404);
   const failed=await fixture(),reason=(await db.query("SELECT id FROM delivery_failure_reasons WHERE code='OTHER'")).rows[0];
   await j(api(failed)+'/submit',{cookie,method:'POST',body:{outcome:'CANCELLED',failure_reason_id:reason.id,notes:'Synthetic closed premises'}});
   assert.equal((await db.query('SELECT count(*) FROM completion_notifications WHERE delivery_request_id=$1',[failed.r.id])).rows[0].count,'0');
  });
  await t.test('logout, expiry, lost-phone revocation and deactivation/reactivation never restore an old session or login link',async()=>{
   const spare=(await db.query("INSERT INTO app_users(full_name,email,role) VALUES('Spare driver','spare@driver-app.test.invalid','DRIVER') RETURNING id")).rows[0].id;
   await db.query("INSERT INTO driver_contacts(driver_id,phone_e164,updated_by) VALUES($1,'+60000001234',$2)",[spare,users.LOGISTICS]);
   let spareCookie=await login(spare);await request('/api/driver/logout',{cookie:spareCookie,method:'POST'});await request('/api/driver/me',{cookie:spareCookie},401);
   spareCookie=await login(spare);const unused=await issue(spare),lostPhoneDelivery=await fixture(spare,-2);
   await request(`/api/drivers/${spare}/revoke-sessions`,{role:'MANAGEMENT',method:'POST'});await request('/api/driver/me',{cookie:spareCookie},401);await request(new URL(unused.url).pathname,{},404);
   await request(`/api/pod/${lostPhoneDelivery.secret}`,{},404);
   spareCookie=await login(spare);const pending=await issue(spare);
   await request(`/api/config/drivers/${spare}/status`,{role:'LOGISTICS',method:'PATCH',body:{is_active:false,reason:'Synthetic deactivation'}});
   await request(`/api/config/drivers/${spare}/status`,{role:'LOGISTICS',method:'PATCH',body:{is_active:true,reason:'Synthetic reactivation'}});
   await request('/api/driver/me',{cookie:spareCookie},401);await request(new URL(pending.url).pathname,{},404);
   spareCookie=await login(spare);const oldPhoneLink=await issue(spare);
   await request(`/api/config/drivers/${spare}`,{role:'LOGISTICS',method:'PUT',body:{full_name:'Spare driver',email:'spare@driver-app.test.invalid',phone_number:'+60000005678'}});
   await request('/api/driver/me',{cookie:spareCookie},401);await request(new URL(oldPhoneLink.url).pathname,{},404);
   spareCookie=await login(spare);await db.query("UPDATE driver_sessions SET created_at=NOW()-INTERVAL '2 hours',expires_at=NOW()-INTERVAL '1 hour' WHERE driver_id=$1 AND revoked_at IS NULL",[spare]);await request('/api/driver/me',{cookie:spareCookie},401);
   const stale=await issue(spare);await db.query("UPDATE driver_login_links SET created_at=NOW()-INTERVAL '2 hours',expires_at=NOW()-INTERVAL '1 hour' WHERE driver_id=$1 AND used_at IS NULL",[spare]);await request(new URL(stale.url).pathname,{},404);
  });
  await t.test('secure cookie follows configured HTTPS, and audit failures roll back photo completion and notifications',async()=>{
   process.env.PUBLIC_BASE_URL='https://demo.example.invalid';const issued=await issue(),r=await request(new URL(issued.url).pathname,{},302);assert.match(r.headers.get('set-cookie'),/; Secure/);process.env.PUBLIC_BASE_URL=root;
   const f=await fixture(),uploaded=await photo(f);
   await db.query("CREATE FUNCTION fail_driver_notice() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Synthetic notice failure'; END $$");
   await db.query('CREATE TRIGGER fail_driver_notice BEFORE INSERT ON completion_notifications FOR EACH ROW EXECUTE FUNCTION fail_driver_notice()');
   await complete(f,cookie,500);
   assert.equal((await db.query('SELECT status FROM delivery_schedules WHERE id=$1',[f.s.id])).rows[0].status,'PLANNED');assert.equal((await db.query('SELECT pod_submission_id FROM pod_photos WHERE id=$1',[uploaded.id])).rows[0].pod_submission_id,null);
   await db.query('DROP TRIGGER fail_driver_notice ON completion_notifications');
  });
  await t.test('demo DRIVER button opens the app, and demo logout revokes that driver session even without its scoped cookie',async()=>{
   const loginResponse=await fetch(demoRoot+'/demo/login',{method:'POST',headers:{Origin:demoRoot,'Content-Type':'application/json'},body:JSON.stringify({email:'driver-review@test.invalid',key:demoKey})});assert.equal(loginResponse.status,200);
   const demoCookie=loginResponse.headers.get('set-cookie').split(';')[0],html=await (await fetch(demoRoot+'/demo',{headers:{Cookie:demoCookie}})).text();
   const csrf=/const csrf="([a-f0-9]+)"/.exec(html)[1],headers={Cookie:demoCookie,Origin:demoRoot,'X-Demo-CSRF':csrf,'Content-Type':'application/json'};
   const selected=await fetch(demoRoot+'/demo/role',{method:'POST',headers,body:JSON.stringify({role:'DRIVER'})});assert.equal(selected.status,200);
   const {redirect}=await selected.json();assert.match(redirect,/^\/api\/driver-login\/[a-f0-9]{64}$/);
   const opened=await fetch(demoRoot+redirect,{redirect:'manual'});assert.equal(opened.status,302);
   const driverCookie=opened.headers.get('set-cookie').split(';')[0];assert.equal(opened.headers.get('location'),'/api/driver/app');
   assert.equal((await fetch(demoRoot+'/api/driver/me',{headers:{Cookie:driverCookie}})).status,200);
   assert.equal((await fetch(demoRoot+'/demo/logout',{method:'POST',headers})).status,200);
   assert.equal((await fetch(demoRoot+'/api/driver/me',{headers:{Cookie:driverCookie}})).status,401);
  });
 }finally{if(originalBase===undefined)delete process.env.PUBLIC_BASE_URL;else process.env.PUBLIC_BASE_URL=originalBase;for(const app of [server,demo])if(app)await new Promise(r=>app.close(r));if(db)await db.end();await pool.end();}
});
