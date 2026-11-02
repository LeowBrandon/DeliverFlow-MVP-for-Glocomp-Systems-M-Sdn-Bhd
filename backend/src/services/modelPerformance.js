import {check} from '../errors.js';
import {bodyObject} from '../validation.js';
import {reviewConfidence} from './insightQuality.js';

export const USE_CASES=[
 {id:'delivery_follow_up',label:'Delivery follow-up',question:'Which recorded requests need approval, scheduling or status verification first?',owner:'Approvers and Logistics',evidence:['pending_approval','approved_unscheduled','past_due_requests','outstanding_requests'],limitation:'A past requested date is a review flag; it does not prove late delivery or its cause.'},
 {id:'cost_coverage',label:'Cost-estimate coverage',question:'Is the estimate coverage sufficient for a budget discussion, and who must supply missing estimates?',owner:'Requesting team and Management',evidence:['missing_estimates','estimated_cost_rm'],limitation:'Known estimates are partial when values are missing. Neither actual spending nor savings is measured.'},
 {id:'document_completeness',label:'Document completeness',question:'Which confirmed forms need missing values checked before they support a management review?',owner:'Document owner and Procurement / Sales',evidence:['reviewed_scanned_forms','scanned_forms_missing_amount'],limitation:'Count forms separately from deliveries. Missing amounts can be expected on some form types; verify the source.'},
];
export const OCR_FIELDS=['reference_number','so_number','po_number','customer_name','delivery_address','document_date','amount_rm'];
const critical=['reference_number','customer_name','delivery_address','document_date','amount_rm'];
export function normalizeField(value,key){
 const s=String(value??'').normalize('NFKC').toLocaleLowerCase('en').trim().replace(/\s+/g,' ');
 return key==='amount_rm'&&/^\d+(\.\d{1,2})?$/.test(s)?Number(s).toFixed(2):s;
}
function percentile(values,p){if(!values.length)return null;const a=[...values].sort((x,y)=>x-y);return a[Math.max(0,Math.ceil(a.length*p)-1)];}
const pct=(a,b)=>b?Math.round(10000*a/b)/100:null;
export function ocrPerformance(documents){
 const groups=new Map();
 // Compare both readers with one latest confirmed reference per exact source.
 const unique=new Map();
 for(const doc of [...documents].sort((a,b)=>String(b.reviewed_at).localeCompare(String(a.reviewed_at))))if(!unique.has(doc.sha256))unique.set(doc.sha256,doc);
 for(const doc of unique.values())for(const reading of doc.extraction?.results??[]){
  const revision=reading.model_revision??'unversioned',pipeline=reading.pipeline_version??'unversioned',origin=doc.sample_origin??'unknown';
  const key=JSON.stringify([reading.model_id,revision,pipeline,origin]);
  if(!groups.has(key))groups.set(key,{model_id:reading.model_id,label:reading.technical_name??reading.model_id,model_revision:revision,pipeline_version:pipeline,sample_origin:origin,documents:0,correct_fields:0,reference_fields:0,critical_passes:0,spurious_fields:0,blank_reference_fields:0,times:[],per_field:Object.fromEntries(OCR_FIELDS.map(f=>[f,{correct:0,total:0}]))});
  const g=groups.get(key),truth=doc.reviewed_fields;g.documents++;
  let pass=true;
  for(const field of OCR_FIELDS){
   const gold=normalizeField(truth[field],field),pred=normalizeField(reading.fields?.[field],field),match=gold===pred;
   if(gold){g.reference_fields++;g.correct_fields+=Number(match);g.per_field[field].total++;g.per_field[field].correct+=Number(match);}
   else{g.blank_reference_fields++;g.spurious_fields+=Number(!!pred);}
   if((gold&&critical.includes(field)&&!match)||(!gold&&pred))pass=false;
  }
  g.critical_passes+=Number(pass);if(Number.isFinite(reading.elapsed_s))g.times.push(reading.elapsed_s);
 }
 return [...groups.values()].map(({times,...g})=>({...g,field_exact_match_pct:pct(g.correct_fields,g.reference_fields),spurious_field_pct:pct(g.spurious_fields,g.blank_reference_fields),
  critical_document_confidence:reviewConfidence(g.critical_passes,g.documents),median_processing_s:percentile(times,.5),p95_processing_s:percentile(times,.95)}));
}

export async function saveDecisionReview(db,actor,id,body){
 const checks=['evidence_supported','relevant','actionable','safe'];
 bodyObject(body,['use_case','sample_origin',...checks,'baseline_comparison','decision','action_note']);
 check(USE_CASES.some(c=>c.id===body.use_case),400,'Choose a business use case');
 check(['synthetic','client_sample'].includes(body.sample_origin),400,'Label the evidence source');
 check(checks.every(k=>typeof body[k]==='boolean'),400,'Answer all four decision checks');
 check(['better','same','worse','cannot_judge'].includes(body.baseline_comparison),400,'Compare with the standard summary');
 check(['follow_up','verify_data','no_action'].includes(body.decision),400,'Record the next decision');
 check(typeof body.action_note==='string'&&body.action_note.trim().length>=10&&body.action_note.length<=2000,400,'Describe the next action, responsible team and evidence (10–2000 characters)');
 const run=(await db.query('SELECT source FROM ai_insight_runs WHERE id=$1 AND actor_id=$2',[id,actor.id])).rows[0];
 check(run,404,'Insight not found');check(run.source==='ai',400,'A standard-summary fallback is not an AI output');
 // Reviews are immutable; corrections are new model runs, so rating history cannot disappear.
 const row=await db.query(`INSERT INTO ai_decision_reviews(run_id,actor_id,use_case,sample_origin,evidence_supported,relevant,actionable,safe,baseline_comparison,decision,action_note)
  VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT(run_id,actor_id,use_case) DO NOTHING RETURNING id`,
  [id,actor.id,body.use_case,body.sample_origin,...checks.map(k=>body[k]),body.baseline_comparison,body.decision,body.action_note.trim()]);
 check(row.rowCount===1,409,'This run already has a review for this use case. Generate a new output for a new review.');
 return {saved:true};
}

export async function performanceDashboard(db,service){
 const catalog=service.catalog?.().models??[],models=[];
 for(const model of catalog){
  const params=[model.served_model,model.revision??'',model.prompt_version];
  const runs=(await db.query(`SELECT source,latency_ms FROM ai_insight_runs WHERE model=$1 AND COALESCE(model_revision,'')=$2 AND prompt_version=$3 AND attempted=TRUE AND cached=FALSE`,params)).rows;
  const reviews=(await db.query(`SELECT DISTINCT ON(r.snapshot_id,d.use_case) d.*,r.snapshot_id FROM ai_decision_reviews d JOIN ai_insight_runs r ON r.id=d.run_id
   WHERE r.model=$1 AND COALESCE(r.model_revision,'')=$2 AND r.prompt_version=$3 ORDER BY r.snapshot_id,d.use_case,d.created_at DESC,d.id DESC`,params)).rows;
  models.push({...model,attempts:runs.length,valid_outputs:runs.filter(r=>r.source==='ai').length,valid_output_pct:pct(runs.filter(r=>r.source==='ai').length,runs.length),
   median_elapsed_s:percentile(runs.map(r=>r.latency_ms/1000),.5),p95_elapsed_s:percentile(runs.map(r=>r.latency_ms/1000),.95),
   use_cases:USE_CASES.flatMap(c=>['synthetic','client_sample'].map(origin=>{
    const rows=reviews.filter(r=>r.use_case===c.id&&r.sample_origin===origin),accepted=rows.filter(r=>r.evidence_supported&&r.relevant&&r.actionable&&r.safe),better=accepted.filter(r=>r.baseline_comparison==='better');
    return {use_case:c.id,sample_origin:origin,accepted:reviewConfidence(accepted.length,rows.length),improved_over_standard:reviewConfidence(better.length,rows.length),
     decisions:Object.fromEntries(['follow_up','verify_data','no_action'].map(id=>[id,rows.filter(r=>r.decision===id).length]))};
   }))});
 }
 const docs=(await db.query("SELECT sha256,sample_origin,extraction,reviewed_fields,reviewed_at FROM scanned_documents WHERE status='reviewed' ORDER BY reviewed_at DESC")).rows;
 return {version:'business-evaluation-v1',generated_at:new Date().toISOString(),use_cases:USE_CASES,models,ocr:ocrPerformance(docs),
  score_definition:'95% Wilson lower bound on the observed pass rate. It is not a probability that one new answer is correct.',
  limitations:[
   'Synthetic and client-sample reviews are shown separately. Client-sample labels are supplied by reviewers; no client acceptance is inferred.',
   'AI confidence uses one latest review per distinct report snapshot and use case, across reviewers. Repeated generations do not increase the independent case count.',
   'OCR confidence uses one latest confirmed reference per exact source hash. Near-duplicate forms and related report snapshots can still be correlated; these are descriptive intervals.',
   'Human corrections are a reviewed reference, not independently double-checked ground truth. Verify labels and use held-out client cases before acceptance.',
   'App latency includes loading and validation; samples are not a controlled throughput benchmark. Attempt counts exclude cache hits and pre-024 runs with unknown attempt status.',
   'Decision confidence is conditional on reviewed valid outputs. Unreviewed or fallback outputs are not accepted cases; compare valid-output yield separately and review all outputs to reduce selection bias.',
   'Insight models select topics; facts and action wording are rendered by the server. Valid figures alone do not demonstrate added model value.',
   'No automatic approvals, scheduling, spending decisions, client acceptance or retraining occur from these scores.',
  ]};
}
