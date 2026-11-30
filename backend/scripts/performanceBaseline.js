import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {readFile,readdir,mkdir,writeFile} from 'node:fs/promises';
import {performance} from 'node:perf_hooks';
import os from 'node:os';
import pg from 'pg';
import pool from '../src/config/db.js';
import {createApp} from '../server.js';
import {hashToken} from '../src/auth.js';

assert.ok(process.argv.includes('--isolated-performance-test'),'Explicit --isolated-performance-test flag required');
const schema=`df_perf_${Date.now()}_${randomBytes(4).toString('hex')}`;
assert.match(schema,/^df_perf_\d+_[a-f0-9]{8}$/);
const phases=[],logisticsQueue=[],managementQueue=[];
const created=[];
let database,server,root,sampler;
const telemetry={peak_rss_bytes:0,peak_pool_waiting:0,peak_pool_clients:0};
const startDay=new Date(Date.now()+8*3600000+86400000).toISOString().slice(0,10);
const endDay=new Date(Date.parse(startDay)+27*86400000).toISOString().slice(0,10);
const reportDirectory=new URL('../../tmp/performance/',import.meta.url);

function sample(){
  telemetry.peak_rss_bytes=Math.max(telemetry.peak_rss_bytes,process.memoryUsage().rss);
  telemetry.peak_pool_waiting=Math.max(telemetry.peak_pool_waiting,database?.waitingCount??0);
  telemetry.peak_pool_clients=Math.max(telemetry.peak_pool_clients,database?.totalCount??0);
}
function percentile(values,p){
  if(!values.length)return null;
  const sorted=[...values].sort((a,b)=>a-b);
  return Math.round(sorted[Math.max(0,Math.ceil(p*sorted.length)-1)]*10)/10;
}
function summarize(samples){
  const values=samples.map(row=>row.ms);
  return {requests:samples.length,failures:samples.filter(row=>!row.ok).length,
    median_ms:percentile(values,0.5),p95_ms:percentile(values,0.95),p99_ms:percentile(values,0.99),
    max_ms:values.length?Math.round(Math.max(...values)*10)/10:null};
}
async function request(actor,method,path,body,expected,samples,label){
  const started=performance.now();
  let status=0,result,error;
  try{
    const response=await fetch(root+path,{
      method,headers:{Authorization:`Bearer ${actor.token}`,...(body?{'Content-Type':'application/json'}:{})},
      body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(30000),
    });
    status=response.status;
    result=await response.json();
    if(status!==expected)error=String(result.error??'Unexpected HTTP status').slice(0,180);
  }catch(failure){error=failure.name;}
  samples.push({operation:label,ms:performance.now()-started,status,ok:!error,...(error?{error}:{})});
  return error?null:result;
}
async function browse(actor,index,samples){
  const paths=[
    ['/requests?limit=50','Dashboard requests'],
    [`/availability?date=${startDay}&days=7`,'Weekly availability'],
    ['/delivery-records?limit=50','Delivery records'],
    ['/status-notifications','Status notifications'],
  ];
  if(actor.role==='MANAGEMENT')paths.push([`/reports/management?from=${startDay}&to=${endDay}`,'Management report']);
  const [path,label]=paths[index%paths.length];
  await request(actor,'GET',path,undefined,200,samples,label);
}
async function submitRequest(actor,samples){
  if(created.length>=100)return false;
  // Reserve the sequence synchronously so concurrent submitters cannot exceed
  // the fixed limit; only successful IDs are used for follow-up approval work.
  const sequence=created.length;
  created.push(null);
  const result=await request(actor,'POST','/requests',{
    customer_name:`Synthetic load order ${sequence}`,delivery_address:'Synthetic test destination',
    customer_contact_phone:'+60000000000',so_number:`PERF-SO-${sequence}`,po_numbers:[`PERF-PO-${sequence}`],
    delivery_type:'NORMAL',requested_date:startDay,preferred_run:'MORNING',shipment_weight_kg:10,
    destination_region:'Selangor',delivery_locality:'Synthetic locality',
  },201,samples,'Submit request');
  if(result){
    created[sequence]=result.request.id;
    logisticsQueue.push({id:result.request.id,instance:result.approval_instance.id});
  }
  return true;
}
async function logisticsReview(actor,job,samples){
  let view=await request(actor,'GET',`/requests/${job.id}`,undefined,200,samples,'Approval detail');
  if(!view)return;
  const common={approval_instance_id:job.instance,reason:'Synthetic performance review'};
  const reviewed=await request(actor,'PUT',`/requests/${job.id}/priority`,{...common,priority:'NORMAL',urgency:'NORMAL'},200,samples,'Review priority');
  if(!reviewed)return;
  common.approval_instance_id=reviewed.approval_instance.id;
  view=await request(actor,'GET',`/requests/${job.id}`,undefined,200,samples,'Approval detail');
  if(!view)return;
  if(!await request(actor,'PUT',`/requests/${job.id}/packaging`,{...common,packages:[{unit:'BX',quantity:1,gross_weight_kg:10}],expected_packages:[]},200,samples,'Review packaging'))return;
  const step=view.steps.find(row=>row.approver_role==='LOGISTICS');
  const result=await request(actor,'POST',`/requests/${job.id}/approvals/${step.id}`,
    {decision:'APPROVED',remarks:'Synthetic Logistics load review'},200,samples,'Logistics approval');
  if(result)managementQueue.push({id:job.id,step:view.steps.find(row=>row.approver_role==='MANAGEMENT').id});
}
async function managementReview(actor,job,samples){
  await request(actor,'POST',`/requests/${job.id}/approvals/${job.step}`,
    {decision:'APPROVED',remarks:'Synthetic Management load review'},200,samples,'Management approval');
}
async function phase(name,actors,seconds,mixed=false){
  const samples=[],started=performance.now(),cpu=process.cpuUsage();
  const until=started+seconds*1000;
  await Promise.all(actors.map(async actor=>{
    let iteration=0;
    while(performance.now()<until){
      if(mixed&&actor.role==='LOGISTICS'&&logisticsQueue.length){
        await logisticsReview(actor,logisticsQueue.shift(),samples);
      }else if(mixed&&actor.role==='MANAGEMENT'&&managementQueue.length){
        await managementReview(actor,managementQueue.shift(),samples);
      }else if(mixed&&['SALES','PROCUREMENT','PRODUCT'].includes(actor.role)&&iteration%4===0&&created.length<100){
        await submitRequest(actor,samples);
      }else await browse(actor,iteration,samples);
      iteration++;
    }
  }));
  const elapsed=(performance.now()-started)/1000,usage=process.cpuUsage(cpu);
  const operations=[...new Set(samples.map(row=>row.operation))].sort().map(operation=>({
    operation,...summarize(samples.filter(row=>row.operation===operation)),
  }));
  const result={name,virtual_users:actors.length,elapsed_seconds:Math.round(elapsed*100)/100,
    ...summarize(samples),requests_per_second:Math.round(samples.length/elapsed*10)/10,
    combined_node_cpu_seconds:(usage.user+usage.system)/1000000,operations,
    errors:samples.filter(row=>!row.ok).slice(0,20).map(({operation,status,error})=>({operation,status,error}))};
  phases.push(result);
  console.log(JSON.stringify({phase:name,...summarize(samples),elapsed_seconds:result.elapsed_seconds}));
}

try{
  await pool.query(`CREATE SCHEMA ${schema}`);
  database=new pg.Pool({...pool.options,password:pool.options.password,options:`-c search_path=${schema}`,max:10});
  assert.equal((await database.query('SELECT current_schema() AS name')).rows[0].name,schema);
  console.log('Preparing isolated performance schema:',schema);
  const directory=new URL('../../database/migrations/',import.meta.url);
  for(const file of (await readdir(directory)).filter(name=>/^\d{3}_.+\.sql$/.test(name)).sort()){
    await database.query(await readFile(new URL(file,directory),'utf8'));
  }
  await database.query(await readFile(new URL('../../database/seeds/001_demo_approval_workflows.sql',import.meta.url),'utf8'));
  const actors=[];
  for(let i=0;i<50;i++){
    const role=i<20?'SALES':i<25?'PROCUREMENT':i<30?'PRODUCT':i<45?'LOGISTICS':'MANAGEMENT';
    const user=(await database.query('INSERT INTO app_users(full_name,email,role) VALUES($1,$2,$3) RETURNING id',
      [`Synthetic performance user ${i}`,`user-${i}@performance.invalid`,role])).rows[0];
    const token=randomBytes(32).toString('hex');
    await database.query("INSERT INTO api_access_tokens(user_id,token_hash,expires_at) VALUES($1,$2,NOW()+INTERVAL '1 hour')",[user.id,hashToken(token)]);
    actors.push({...user,role,token});
  }
  const logistics=actors.find(actor=>actor.role==='LOGISTICS'),manager=actors.find(actor=>actor.role==='MANAGEMENT');
  const requesterIds=actors.filter(actor=>['SALES','PROCUREMENT','PRODUCT'].includes(actor.role)).map(actor=>actor.id);
  await database.query("INSERT INTO delivery_pricing(delivery_type,base_cost_rm,per_kg_rm,updated_by) VALUES('NORMAL',600,0,$1),('PROJECT',600,0,$1)",[manager.id]);
  const ids=(await database.query(`INSERT INTO delivery_requests
    (requested_by,customer_name,delivery_address,delivery_type,requested_date,preferred_run,status,shipment_weight_kg,
     so_number,po_number,po_numbers,destination_region,delivery_zone,estimated_cost_rm,packages,priority_review_required)
    SELECT ($1::bigint[])[1+(i-1)%30],'Synthetic customer '||i,'Synthetic address '||i,'NORMAL',
      $2::date+((i-1)/40)%28,CASE WHEN ((i-1)/10)%2=0 THEN 'MORNING' ELSE 'AFTERNOON' END,
      CASE WHEN i<=1000 THEN 'APPROVED' ELSE 'PENDING' END,10,
      'SEED-SO-'||i,'SEED-PO-'||i,ARRAY['SEED-PO-'||i],'Selangor','Local',600,
      '[{"unit":"BX","quantity":1,"gross_weight_kg":10}]'::jsonb,FALSE
    FROM generate_series(1,2000) AS seed(i) RETURNING id`,[requesterIds,startDay])).rows.map(row=>row.id);
  const approvedIds=ids.slice(0,1000);
  const batches=(await database.query(`INSERT INTO delivery_batches
    (delivery_request_id,batch_number,do_number,weight_kg,packages,requested_date,preferred_run,created_by)
    SELECT id,1,'SEED-DO-'||id,shipment_weight_kg,packages,requested_date,preferred_run,$2
    FROM delivery_requests WHERE id=ANY($1::bigint[]) RETURNING id,delivery_request_id`,[approvedIds,logistics.id])).rows;
  const batchByRequest=new Map(batches.map(batch=>[batch.delivery_request_id,batch.id]));
  const resources=[];
  for(let i=0;i<20;i++){
    const driver=(await database.query("INSERT INTO app_users(full_name,email,role) VALUES($1,$2,'DRIVER') RETURNING id",
      [`Synthetic performance driver ${i}`,`driver-${i}@performance.invalid`])).rows[0];
    const vehicle=(await database.query("INSERT INTO vehicles(plate_number,vehicle_type,max_load_kg) VALUES($1,'VAN',1000) RETURNING id",[`PERF-VAN-${i}`])).rows[0];
    resources.push({driver:driver.id,vehicle:vehicle.id});
  }
  for(let tripIndex=0;tripIndex<100;tripIndex++){
    const resource=resources[tripIndex%resources.length];
    const trip=(await database.query(`INSERT INTO delivery_trips
      (vehicle_id,driver_id,delivery_zone,scheduled_start,scheduled_end,max_stops,created_by)
      VALUES($1,$2,'Local',($3::date+($4/4))::timestamp AT TIME ZONE 'Asia/Kuala_Lumpur'+INTERVAL '10 hours'+($4%2)*INTERVAL '5 hours',
        ($3::date+($4/4))::timestamp AT TIME ZONE 'Asia/Kuala_Lumpur'+INTERVAL '12 hours'+($4%2)*INTERVAL '5 hours',20,$5) RETURNING *`,
    [resource.vehicle,resource.driver,startDay,tripIndex,logistics.id])).rows[0];
    const requests=approvedIds.slice(tripIndex*10,tripIndex*10+10);
    await database.query(`INSERT INTO delivery_schedules
      (delivery_request_id,batch_id,trip_id,vehicle_id,driver_id,scheduled_start,scheduled_end,status,scheduled_by)
      SELECT r.id,b.batch,$3,$4,$5,$6,$7,CASE WHEN r.ordinality%5=0 THEN 'COMPLETED' ELSE 'PLANNED' END,$8
      FROM unnest($1::bigint[]) WITH ORDINALITY AS r(id,ordinality)
      JOIN unnest($1::bigint[],$2::bigint[]) AS b(request_id,batch) ON b.request_id=r.id`,
    [requests,requests.map(id=>batchByRequest.get(id)),trip.id,resource.vehicle,resource.driver,trip.scheduled_start,trip.scheduled_end,logistics.id]);
  }
  for(const table of ['delivery_requests','delivery_batches','delivery_schedules','delivery_trips',
    'app_users','api_access_tokens','delivery_approval_instances','delivery_approval_instance_steps',
    'request_status_notifications','logistics_allocations','pod_submissions']){
    await database.query(`ANALYZE ${schema}.${table}`);
  }
  server=createApp(database).listen(0,'127.0.0.1');
  await new Promise((resolve,reject)=>{server.once('listening',resolve);server.once('error',reject)});
  root=`http://127.0.0.1:${server.address().port}/api`;
  console.log('Isolated performance schema:',schema);
  console.log('Dataset: 50 staff accounts, 20 drivers, 20 vehicles, 2,000 requests, 1,000 batches/schedules, 100 shared trips.');
  sampler=setInterval(sample,100);
  await phase('Warm-up',actors,3);
  await phase('Read workload',actors,20);
  await phase('Mixed submissions and approvals',actors,20,true);
  const drainSamples=[];
  const drainStart=performance.now();
  await Promise.all(actors.filter(actor=>actor.role==='LOGISTICS').map(async actor=>{
    while(logisticsQueue.length)await logisticsReview(actor,logisticsQueue.shift(),drainSamples);
  }));
  await Promise.all(actors.filter(actor=>actor.role==='MANAGEMENT').map(async actor=>{
    while(managementQueue.length)await managementReview(actor,managementQueue.shift(),drainSamples);
  }));
  phases.push({name:'Drain remaining approvals',elapsed_seconds:Math.round((performance.now()-drainStart)/10)/100,...summarize(drainSamples)});
  const successful=created.filter(Boolean);
  const correctness=(await database.query(`SELECT count(DISTINCT r.id)::int AS requests,
    count(DISTINCT r.id) FILTER(WHERE r.status='APPROVED')::int AS approved,
    count(DISTINCT a.id)::int AS approval_instances,
    count(DISTINCT a.id) FILTER(WHERE a.superseded_at IS NULL)::int AS current_approval_instances,
    count(DISTINCT n.id)::int AS approval_notifications
    FROM delivery_requests r JOIN delivery_approval_instances a ON a.delivery_request_id=r.id
    LEFT JOIN request_status_notifications n ON n.delivery_request_id=r.id AND n.event_type='REQUEST_APPROVED'
    WHERE r.id=ANY($1::bigint[])`,[successful])).rows[0];
  sample();
  const failures=phases.reduce((sum,result)=>sum+result.failures,0);
  const result={
    generated_at:new Date().toISOString(),schema,git_head:(await import('node:child_process')).execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),
    source_state:'Current local working tree, including uncommitted changes.',
    environment:{os:os.type(),os_release:os.release(),logical_cpus:os.cpus().length,cpu_model:os.cpus()[0]?.model,
      total_ram_gb:Math.round(os.totalmem()/1024**3),node:process.version,postgresql:(await database.query('SHOW server_version')).rows[0].server_version,
      application_pool_max:10},
    dataset:{staff:50,drivers:20,vehicles:20,requests:2000,batches:1000,schedules:1000,shared_trips:100},
    workload:'50 closed-loop HTTP virtual users with no think time. 20 Sales, 5 Procurement, 5 Product, 15 Logistics, 5 Management. 100 new requests target both Logistics and Management approval.',
    phases,telemetry,correctness,submitted:successful.length,http_failures:failures,
    limitations:[
      'Local API baseline. The HTTP generator and Express API share one Node process on this workstation; PostgreSQL is local.',
      'Node RSS/CPU include the HTTP generator and API. PostgreSQL process CPU/RAM and disk latency were not measured.',
      'No browser rendering, TLS/proxy/firewall, real IdP/MFA, email/WABA, upload/download traffic, AI or target-VM acceptance.',
      'Synthetic scheduling data is seeded directly; submissions, priority, packaging and both approval levels use real authenticated HTTP routes.',
      'No client-approved response-time SLA is assumed. Latencies are recorded observations.',
      'The isolated schema is retained for review; business and demo schemas are untouched.',
    ],
  };
  await mkdir(reportDirectory,{recursive:true});
  await writeFile(new URL(`${schema}.json`,reportDirectory),JSON.stringify(result,null,2));
  console.log(JSON.stringify({report_file:`tmp/performance/${schema}.json`,http_failures:failures,correctness,telemetry}));
  assert.equal(failures,0,'Unexpected HTTP failures were observed');
  assert.equal(successful.length,100,'The mixed workload must submit all 100 target requests');
  assert.equal(correctness.requests,successful.length);
  assert.equal(correctness.approved,successful.length);
  assert.equal(correctness.current_approval_instances,successful.length);
  assert.equal(correctness.approval_notifications,successful.length);
}finally{
  clearInterval(sampler);
  if(server)await new Promise(resolve=>server.close(resolve));
  await database?.end();
  await pool.end();
}
