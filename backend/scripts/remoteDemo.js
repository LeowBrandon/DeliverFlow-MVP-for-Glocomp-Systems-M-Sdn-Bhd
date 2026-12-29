import {reviewPriority} from '../src/services/priorityReview.js';
import {startOverdueNotifier} from '../src/services/overdueNotifications.js';
// Explicit opt-in demo. Runs static React + API in an isolated schema, never the public business schema.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile,readdir,mkdir,writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import pool from '../src/config/db.js';
import { createDemoApp,demoRoles } from '../src/services/demoAccess.js';
import { submit,decide,savePackaging } from '../src/services/deliveries.js';
import { createTrip,assignTrip } from '../src/services/trips.js';

assert.ok(process.argv.includes('--isolated-remote-demo'),'Explicit --isolated-remote-demo flag required');
assert.notEqual(process.env.NODE_ENV,'production');
assert.ok(['127.0.0.1','localhost','::1'].includes(process.env.DB_HOST));
const privateDir=new URL('../../database/private-imports/remote-demo/',import.meta.url);
const previous=process.argv.includes('--resume') ? JSON.parse(await readFile(new URL('access-private.json',privateDir),'utf8')) : null;
if(previous) assert.match(previous.schema,/^df_demo_\d+_[a-f0-9]{8}$/);
if(previous?.public_url) process.env.PUBLIC_BASE_URL=new URL(previous.public_url).origin;
const emails=previous ? previous.recipients.map(r=>r.email) : process.argv.filter(a=>a.startsWith('--email=')).map(a=>a.slice(8).trim().toLowerCase());
assert.ok(emails.length>0 && emails.length<=10 && emails.every(e=>/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)));
const schema=previous?.schema ?? `df_demo_${Date.now()}_${randomBytes(4).toString('hex')}`;
const expiresAt=new Date(previous?.expires_at ?? Date.now()+48*3600000);
assert.ok(Number.isFinite(+expiresAt) && +expiresAt>Date.now(),'The saved demo has expired');
const db=new pg.Pool({...pool.options,password:pool.options.password,options:`-c search_path=${schema} -c statement_timeout=15000 -c lock_timeout=5000`});
let server,stopping=false,stopOverdue;
async function stop() {
  if(stopping)return;stopping=true;
  if(server) await new Promise(resolve=>server.close(resolve));
  if(stopOverdue)await stopOverdue();
  await db.query('UPDATE api_access_tokens SET revoked_at=NOW() WHERE revoked_at IS NULL').catch(()=>{});
  await db.end();await pool.end();process.exit();
}
try {
  const distPath=fileURLToPath(new URL('../../frontend/dist/',import.meta.url));
  await readFile(new URL('../../frontend/dist/index.html',import.meta.url),'utf8');
  const recipients=previous?.recipients ?? [];
  if(!previous) {
  await pool.query(`CREATE SCHEMA ${schema}`);
  const migrations=new URL('../../database/migrations/',import.meta.url);
  for(const name of (await readdir(migrations)).filter(n=>/^\d{3}_.+\.sql$/.test(n)).sort()) await db.query(await readFile(new URL(name,migrations),'utf8'));
  await db.query(await readFile(new URL('../../database/seeds/001_demo_approval_workflows.sql',import.meta.url),'utf8'));
  for(let i=0;i<emails.length;i++) {
    const users={};
    for(const role of demoRoles) users[role]=(await db.query('INSERT INTO app_users(full_name,email,role) VALUES($1,$2,$3) RETURNING id',[`Demo reviewer ${i+1} · ${role}`,`reviewer${i+1}.${role.toLowerCase()}@demo.invalid`,role])).rows[0].id;
    recipients.push({email:emails[i],key:randomBytes(15).toString('base64url'),users});
  }
  const u=recipients[0].users;
  await db.query("INSERT INTO delivery_pricing(delivery_type,base_cost_rm,per_kg_rm,updated_by) VALUES('NORMAL',300,0,$1),('PROJECT',300,0,$1)",[u.MANAGEMENT]);
  await db.query("INSERT INTO vehicles(plate_number,vehicle_type,max_load_kg) VALUES('DEMO-VAN-001','VAN',1000),('DEMO-VAN-002','VAN',1000)");
  const actor=role=>({id:u[role],role});
  const tomorrow=new Date(Date.now()+8*3600000+86400000).toISOString().slice(0,10);
  const requestBody={so_number:'UAT-SO-001',customer_contact_phone:'+60000000000',customer_name:'Demo customer — synthetic',delivery_address:'Demo destination',delivery_type:'NORMAL',destination_region:'Selangor',requested_date:tomorrow,preferred_run:'MORNING',shipment_weight_kg:50};
  let booked=await submit(db,actor('SALES'),requestBody);
  booked=await reviewPriority(db,actor('LOGISTICS'),String(booked.request.id),{priority:'NORMAL',urgency:'NORMAL',approval_instance_id:String(booked.approval_instance.id),reason:'Synthetic demo review'});
  await savePackaging(db,actor('LOGISTICS'),String(booked.request.id),{packages:[{unit:'BX',quantity:5,gross_weight_kg:10}],expected_packages:[],approval_instance_id:String(booked.approval_instance.id)});
  for(const step of (await db.query('SELECT * FROM delivery_approval_instance_steps WHERE approval_instance_id=$1 ORDER BY step_order,id',[booked.approval_instance.id])).rows.filter(s=>s.is_required)) await decide(db,actor(step.approver_role),booked.request.id,String(step.id),{decision:'APPROVED',remarks:'Synthetic demo setup'});
  const trip=await createTrip(db,actor('LOGISTICS'),{vehicle_id:'1',driver_id:u.DRIVER,delivery_zone:'Local',date:tomorrow,run:'MORNING',max_stops:5,scheduled_end:`${tomorrow}T12:00:00+08:00`});
  await assignTrip(db,actor('LOGISTICS'),booked.request.id,{trip_id:trip.id});
  await submit(db,actor('SALES'),{...requestBody,customer_name:'Demo pending Normal — synthetic'});
  let project=await submit(db,actor('SALES'),{...requestBody,delivery_type:'PROJECT',preferred_run:null,customer_name:'Demo pending Management — synthetic'});
  project=await reviewPriority(db,actor('LOGISTICS'),String(project.request.id),{priority:'NORMAL',urgency:'NORMAL',approval_instance_id:String(project.approval_instance.id),reason:'Synthetic demo review'});
  const ready=(await db.query("SELECT * FROM delivery_approval_instance_steps WHERE approval_instance_id=$1 AND status='READY'",[project.approval_instance.id])).rows[0];
  await savePackaging(db,actor('LOGISTICS'),String(project.request.id),{packages:[{unit:'BX',quantity:5,gross_weight_kg:10}],expected_packages:[],approval_instance_id:String(project.approval_instance.id)});
  if(ready?.approver_role==='LOGISTICS') await decide(db,actor('LOGISTICS'),project.request.id,String(ready.id),{decision:'APPROVED',remarks:'Synthetic demo setup'});
  } else await db.query('UPDATE api_access_tokens SET revoked_at=NOW() WHERE revoked_at IS NULL');
  await mkdir(privateDir,{recursive:true,mode:0o700});
  const state={schema,expires_at:expiresAt.toISOString(),port:3201,pid:process.pid,recipients,public_url:previous?.public_url ?? null};
  await writeFile(new URL('access-private.json',privateDir),JSON.stringify(state,null,2),{mode:0o600});
  const instructions=['DeliverFlow temporary test access','Keep these passwords private. Share only with the authorized UAT reviewers.','Use the public HTTPS URL provided by the project team.','These email addresses are shared demo usernames. No email verification code is needed.','All roles are available in this isolated demo; Driver opens a synthetic POD delivery.',`Expires: ${expiresAt.toISOString()}`,...recipients.flatMap(r=>['',`Username: ${r.email}`,`Password: ${r.key}`]),'','Your computer, PostgreSQL, demo server and tunnel must stay running.'];
  await writeFile(new URL('access-instructions-private.txt',privateDir),instructions.join('\r\n'),{mode:0o600});
  for(let i=0;i<recipients.length;i++) await writeFile(new URL(`reviewer-${i+1}-login-private.txt`,privateDir),[`DeliverFlow temporary demo login`,`Username: ${recipients[i].email}`,`Password: ${recipients[i].key}`,`Demo URL: ${previous?.public_url ?? "http://127.0.0.1:3201/demo"}`,`Roles: ${demoRoles.join(', ')}`,`Expires: ${new Intl.DateTimeFormat('en-MY',{timeZone:'Asia/Kuala_Lumpur',dateStyle:'medium',timeStyle:'short'}).format(expiresAt)} Malaysia time`,`Synthetic test data only. Driver opens an assigned POD delivery.`,`This local address works only on the host computer. Remote access still needs the protected HTTPS link.`].join('\r\n'),{mode:0o600});
  server=createDemoApp({db,recipients,expiresAt,distPath,driverApp:true}).listen(3201,'127.0.0.1');
  await new Promise((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject)});
  stopOverdue=startOverdueNotifier(db);
  console.log(`Isolated demo ready on 127.0.0.1:3201; schema ${schema}; expires ${expiresAt.toISOString()}. Private credentials saved under database/private-imports/remote-demo/.`);
  for(const signal of ['SIGINT','SIGTERM']) process.on(signal,()=>void stop());
  const timer=setInterval(()=>{if(Date.now()>=+expiresAt)void stop()},60000);timer.unref();
} catch(error) {console.error('Demo setup failed:',error.code??error.message);process.exitCode=1;await stop();}
