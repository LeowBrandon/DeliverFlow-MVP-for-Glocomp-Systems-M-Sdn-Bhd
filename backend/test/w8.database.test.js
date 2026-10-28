import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {modelFixture} from './helpers/modelFixture.js';
import {reviewConfidence,qualityCatalog} from '../src/services/insightQuality.js';
import {managementReport} from '../src/services/managementReport.js';

test('W8 confidence gates and actionable feedback use human evidence, not format pass counts',{timeout:60000},async()=>{
 const f=await modelFixture();
 async function call(role,path,body,status=200){const r=await fetch(f.base+'/api/reports/management'+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+f.tokens[role],'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});const data=await r.json();assert.equal(r.status,status,JSON.stringify(data));return data;}
 try{
  assert.equal(reviewConfidence(0,0).score_pct,null);
  assert.ok(reviewConfidence(20,20).score_pct<100);
  const catalog=await call('MANAGEMENT','/models');assert.equal(catalog.default_model_id,null);assert.deepEqual(catalog.available_model_ids,[]);
  assert.ok(catalog.models.every(m=>m.business_label&&m.confidence.score_pct===null&&!m.eligible));
  const period={from:'2026-10-01',to:'2026-10-31'};
  await call('MANAGEMENT','/insights',{...period,model_id:'qwen3-8b'},409);assert.equal(f.calls.length,0);
  const {insight}=await call('MANAGEMENT','/insights',{...period,model_id:'qwen3-8b',evaluation:true});
  await call('MANAGEMENT','/insights/'+insight.run_id+'/feedback',{rating:'needs_work'},400);
  await call('ADMIN','/insights/'+insight.run_id+'/feedback',{rating:'needs_work',reason:'missing_topic',comment:'Missing estimate coverage'},404);
  await call('MANAGEMENT','/insights/'+insight.run_id+'/feedback',{rating:'needs_work',reason:'missing_topic',comment:'Missing estimate coverage'});
  const queue=await call('ADMIN','/insights/feedback');assert.equal(queue.feedback.length,1);assert.equal(queue.feedback[0].feedback_comment,'Missing estimate coverage');
  await call('ADMIN','/insights/'+insight.run_id+'/review',{status:'resolved',note:'Add a mandatory missing-estimate flag and versioned re-test.'});
  const row=(await f.db.query('SELECT * FROM ai_insight_runs WHERE id=$1',[insight.run_id])).rows[0];assert.equal(row.review_status,'resolved');assert.equal(row.feedback,'needs_work');
  assert.equal((await f.db.query('SELECT count(*)::int AS n FROM ai_feedback_events WHERE run_id=$1',[insight.run_id])).rows[0].n,2);
  const profile=f.service.catalog().models.find(m=>m.id==='qwen3-8b');
  for(let i=0;i<20;i++)await f.db.query(`INSERT INTO ai_insight_runs(id,actor_id,period_from,period_to,snapshot_id,prompt_version,model,source,latency_ms,evidence_ids,feedback,feedback_at,model_revision)
    VALUES($1,$2,'2026-10-01','2026-10-31',$3,$4,$5,'ai',1,'[]','useful',NOW(),$6)`,[randomUUID(),f.users.MANAGEMENT,i.toString(16).padStart(64,'0'),profile.prompt_version,profile.served_model,profile.revision]);
  const approved=await qualityCatalog(f.db,f.service,{AI_CLIENT_ACCEPTANCE_APPROVED:'true',AI_CONFIDENCE_MIN_REVIEWS:'20',AI_MIN_CONFIDENCE_PCT:'70'});
  assert.deepEqual(approved.available_model_ids,['qwen3-8b']);
  const unapproved=await qualityCatalog(f.db,f.service,{});assert.deepEqual(unapproved.available_model_ids,[]);
  // Duplicate runs for one actor/snapshot must not inflate the review sample count.
  const n=approved.models.find(m=>m.id==='qwen3-8b').confidence.review_count;
  await f.db.query(`INSERT INTO ai_insight_runs(id,actor_id,period_from,period_to,snapshot_id,prompt_version,model,source,latency_ms,evidence_ids,feedback,feedback_at,model_revision)
    VALUES($1,$2,'2026-10-01','2026-10-31',$3,$4,$5,'ai',1,'[]','useful',NOW(),$6)`,[randomUUID(),f.users.MANAGEMENT,'0'.repeat(64),profile.prompt_version,profile.served_model,profile.revision]);
  const after=await qualityCatalog(f.db,f.service,{});assert.equal(after.models.find(m=>m.id==='qwen3-8b').confidence.review_count,n);
 }finally{await f.close();}
});

test('only human-confirmed dated forms enter separate report metrics, never delivery totals',{timeout:60000},async()=>{
 const f=await modelFixture(),id=randomUUID(),period={from:'2026-10-01',to:'2026-10-31'};
 try{
  const before=await managementReport(f.db,period);
  await f.db.query(`INSERT INTO scanned_documents(id,uploaded_by,file_name,mime_type,sha256,document_type,status,extraction)
    VALUES($1,$2,'synthetic.png','image/png',$3,'DO','extracted',$4::jsonb)`,[id,f.users.SALES,'a'.repeat(64),JSON.stringify({results:[{model_id:'ppocr-v4'}]})]);
  const metric=(r,id)=>r.metrics.find(m=>m.id===id).value;
  assert.equal(metric(await managementReport(f.db,period),'reviewed_scanned_forms'),0);
  const fields={reference_number:'TEST-DO-001',so_number:'',po_number:'',customer_name:'SYNTHETIC',delivery_address:'Test address',document_date:'2026-10-20',amount_rm:''};
  const post=async(role,confirmed)=>fetch(f.base+'/api/documents/'+id+'/review',{method:'POST',headers:{Authorization:'Bearer '+f.tokens[role],'Content-Type':'application/json'},body:JSON.stringify({model_id:'ppocr-v4',fields,confirmed})});
  assert.equal((await post('DRIVER',true)).status,403);
  assert.equal((await post('PROCUREMENT',true)).status,404);
  assert.equal((await post('SALES',false)).status,400);
  assert.equal((await post('SALES',true)).status,200);
  const after=await managementReport(f.db,period);
  assert.equal(metric(after,'reviewed_scanned_forms'),1);assert.equal(metric(after,'scanned_forms_missing_amount'),1);
  assert.equal(metric(after,'total_requests'),metric(before,'total_requests'));
  assert.equal((await f.db.query('SELECT count(*)::int AS n FROM scanned_document_reviews WHERE document_id=$1',[id])).rows[0].n,1);
  assert.notEqual(before.snapshot_id,after.snapshot_id);
  const denied=await fetch(f.base+'/api/documents/'+id,{headers:{Authorization:'Bearer '+f.tokens.PROCUREMENT}});assert.equal(denied.status,404);
 }finally{await f.close();}
});
