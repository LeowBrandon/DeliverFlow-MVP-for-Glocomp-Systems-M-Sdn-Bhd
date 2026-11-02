import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {modelFixture} from './helpers/modelFixture.js';
import {ocrPerformance} from '../src/services/modelPerformance.js';

test('OCR compares both readers with one reference, separates versions and excludes blank-field inflation',()=>{
 const fields={reference_number:'DO-1',customer_name:'Test Co',delivery_address:'10 Main Road',document_date:'2026-10-20',amount_rm:'100.00',so_number:'',po_number:''};
 const a={model_id:'a',model_revision:'rev1',pipeline_version:'parser1',fields:{...fields,amount_rm:'100'},elapsed_s:1};
 const b={...a,model_id:'b',fields:{...fields,customer_name:'Wrong',so_number:'INVENTED'}};
 const doc={sha256:'a',reviewed_at:'2026-10-27',sample_origin:'synthetic',reviewed_fields:fields,extraction:{results:[a,b]}};
 const result=ocrPerformance([doc,{...doc,reviewed_at:'2026-10-26'}]);
 assert.equal(result[0].documents,1);assert.equal(result[0].reference_fields,5);assert.equal(result[0].field_exact_match_pct,100);
 assert.ok(result[0].critical_document_confidence.score_pct<100);assert.equal(result[1].correct_fields,4);assert.equal(result[1].spurious_fields,1);assert.equal(result[1].critical_passes,0);
 const versions=ocrPerformance([doc,{...doc,sha256:'b',sample_origin:'client_sample'},{...doc,sha256:'c',extraction:{results:[{...a,pipeline_version:'parser2'}]}}]);
 assert.equal(versions.length,5);
});

test('decision scoring enforces ownership, complete labels and an explicit standard-summary comparison',{timeout:60000},async()=>{
 const f=await modelFixture();
 async function call(role,path,body,status=200){const r=await fetch(f.base+'/api/reports/management'+path,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+f.tokens[role],'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});const data=await r.json();assert.equal(r.status,status,JSON.stringify(data));return data;}
 try{
  const period={from:'2026-10-01',to:'2026-10-31',model_id:'qwen3-8b',evaluation:true};
  const {insight,baseline}=await call('MANAGEMENT','/insights',period);assert.equal(baseline.source,'rules');
  const path='/insights/'+insight.run_id+'/decision-review';
  const review={use_case:'delivery_follow_up',sample_origin:'synthetic',evidence_supported:true,relevant:true,actionable:true,safe:true,baseline_comparison:'same',decision:'follow_up',action_note:'Ask the assigned approver to review the recorded pending request.'};
  await call('SALES','/evaluation',null,403);await call('ADMIN',path,review,404);
  await call('MANAGEMENT',path,{...review,safe:'yes'},400);await call('MANAGEMENT',path,{...review,baseline_comparison:undefined},400);
  await call('MANAGEMENT',path,review);await call('MANAGEMENT',path,review,409);
  let data=await call('MANAGEMENT','/evaluation'),model=data.models.find(m=>m.id==='qwen3-8b');
  assert.equal(model.attempts,1);assert.equal(model.valid_output_pct,100);
  let c=model.use_cases.find(c=>c.use_case==='delivery_follow_up'&&c.sample_origin==='synthetic');
  assert.equal(c.accepted.useful_count,1);assert.equal(c.improved_over_standard.useful_count,0);assert.equal(c.accepted.review_count,1);
  // A new rating of the same report is not a new independent business case.
  f.advance();const next=(await call('MANAGEMENT','/insights',period)).insight;
  await call('MANAGEMENT','/insights/'+next.run_id+'/decision-review',{...review,baseline_comparison:'better'});
  data=await call('MANAGEMENT','/evaluation');c=data.models.find(m=>m.id==='qwen3-8b').use_cases.find(c=>c.use_case==='delivery_follow_up'&&c.sample_origin==='synthetic');
  assert.equal(c.accepted.review_count,1);assert.equal(c.improved_over_standard.useful_count,1);
  // Failed outputs remain in the technical yield denominator and cannot receive an AI scorecard.
  f.advance();f.faults.set('qwen3:8b','error');
  const failed=(await call('MANAGEMENT','/insights',{...period,to:'2026-10-30'})).insight;
  assert.equal(failed.source,'rules');await call('MANAGEMENT','/insights/'+failed.run_id+'/decision-review',review,400);
  data=await call('MANAGEMENT','/evaluation');model=data.models.find(m=>m.id==='qwen3-8b');assert.ok(model.valid_output_pct<100);
  // Other revisions must not contaminate the current model's score.
  await f.db.query(`INSERT INTO ai_insight_runs(id,actor_id,period_from,period_to,snapshot_id,prompt_version,model,source,latency_ms,evidence_ids,model_revision,attempted)
   VALUES($1,$2,'2026-10-01','2026-10-31',$3,$4,'qwen3:8b','ai',1,'[]','old-revision',TRUE)`,[randomUUID(),f.users.MANAGEMENT,'b'.repeat(64),model.prompt_version]);
  assert.equal((await call('MANAGEMENT','/evaluation')).models.find(m=>m.id==='qwen3-8b').attempts,model.attempts);
 }finally{await f.close();}
});
