import {check} from '../errors.js';
import {bodyObject} from '../validation.js';
import {transaction} from './deliveries.js';

export const PURPOSES={
 'qwen3-8b':{business_label:'Management report review',description:'Review priorities from recorded delivery figures. Initial technical pilot candidate; business usefulness needs review.'},
 'gemma-4-12b':{business_label:'Alternative report review',description:'A second view of the same report. Larger runtime; no superior business usefulness has been established.'},
 'qwen3-4b':{business_label:'Lightweight report review',description:'Smaller runtime for evaluation. Earlier responses failed validation; revised configuration needs testing.'},
};
export function confidencePolicy(env=process.env){
 const min=Number(env.AI_CONFIDENCE_MIN_REVIEWS??20),threshold=Number(env.AI_MIN_CONFIDENCE_PCT??80);
 check(Number.isInteger(min)&&min>=5&&min<=10000&&Number.isFinite(threshold)&&threshold>=0&&threshold<=100,500,'Invalid AI review policy');
 return {approved:env.AI_CLIENT_ACCEPTANCE_APPROVED==='true',min_reviews:min,minimum_confidence_pct:threshold};
}
export function reviewConfidence(useful,total){
 if(!total)return {score_pct:null,useful_pct:null,review_count:0,useful_count:0};
 const z=1.96,p=useful/total;
 const lower=(p+z*z/(2*total)-z*Math.sqrt(p*(1-p)/total+z*z/(4*total*total)))/(1+z*z/total);
 return {score_pct:Math.round(lower*1000)/10,useful_pct:Math.round(p*1000)/10,review_count:total,useful_count:useful};
}
export async function qualityCatalog(db,service,env=process.env){
 const base=service.catalog(),policy=confidencePolicy(env),models=[];
 for(const m of base.models){
  const row=(await db.query(`SELECT count(*)::int AS n,count(*) FILTER(WHERE feedback='useful')::int AS useful FROM (
    SELECT DISTINCT ON(snapshot_id,actor_id) feedback FROM ai_insight_runs
    WHERE source='ai' AND model=$1 AND prompt_version=$2 AND COALESCE(model_revision,'')=$3 AND feedback IS NOT NULL
    ORDER BY snapshot_id,actor_id,feedback_at DESC,created_at DESC) latest`,[m.served_model,m.prompt_version,m.revision??''])).rows[0];
  const confidence=reviewConfidence(Number(row.useful),Number(row.n));
  const eligible=m.status==='configured'&&!!m.revision&&policy.approved&&confidence.review_count>=policy.min_reviews&&confidence.score_pct>=policy.minimum_confidence_pct;
  models.push({...m,...(PURPOSES[m.id]??{business_label:'Configured report review',description:'Configured option; independently validate business usefulness.'}),confidence,eligible,
   confidence_note:'Conservative 95% lower bound on user-rated usefulness for this model/prompt version. Not probability that a particular answer is correct.'});
 }
 const choices=models.filter(m=>m.eligible);
 return {...base,models,policy,available_model_ids:choices.map(m=>m.id),default_model_id:choices.find(m=>m.id===base.default_model_id)?.id??choices[0]?.id??null,
   evaluation_default_model_id:base.default_model_id,confidence_basis:'User-reviewed usefulness; latest review per actor and report snapshot. No LLM self-rating.'};
}
export async function authorizeInsight(db,service,body){
 check(body.evaluation===undefined||typeof body.evaluation==='boolean',400,'Invalid evaluation flag');
 if(body.evaluation===true)return;
 check(service.catalog&&service.resolveModel,409,'No AI option has passed the approved confidence policy');
 const catalog=await qualityCatalog(db,service);
 const requested=body.mode==='compare'?service.comparisonModelIds():[service.resolveModel(body.model_id)];
 check(requested.every(id=>catalog.available_model_ids.includes(id)),409,'This option has not passed the approved confidence policy. Use the evaluation workspace to collect reviews; the standard summary remains available.');
}
export const FEEDBACK_REASONS=['incorrect','missing_topic','not_helpful','unclear','other'];
export async function saveFeedback(db,actor,id,body){
 bodyObject(body,['rating','reason','comment']);
 check(['useful','needs_work'].includes(body.rating),400,'Invalid rating');
 const comment=body.comment??'';check(typeof comment==='string'&&comment.length<=2000,400,'Feedback must be at most 2000 characters');
 check(body.rating!=='needs_work'||(FEEDBACK_REASONS.includes(body.reason)&&comment.trim().length>=5),400,'Choose an issue and describe what needs improvement (at least 5 characters)');
 check(body.reason===undefined||body.reason===null||FEEDBACK_REASONS.includes(body.reason),400,'Invalid feedback issue');
 return transaction(db,async tx=>{
  const run=(await tx.query('SELECT source FROM ai_insight_runs WHERE id=$1 AND actor_id=$2 FOR UPDATE',[id,actor.id])).rows[0];
  check(run,404,'Insight not found');check(run.source==='ai',400,'A standard-summary fallback is not an AI answer and cannot receive AI-quality feedback');
  await tx.query(`UPDATE ai_insight_runs SET feedback=$1,feedback_reason=$2,feedback_comment=$3,feedback_at=NOW(),review_status='open',review_note=NULL,reviewed_by=NULL,reviewed_at=NULL WHERE id=$4`,
   [body.rating,body.reason??null,comment.trim()||null,id]);
  await tx.query("INSERT INTO ai_feedback_events(run_id,actor_id,event_type,details) VALUES($1,$2,'feedback',$3::jsonb)",[id,actor.id,JSON.stringify(body)]);
  return {saved:true};
 });
}
export async function feedbackQueue(db){
 return (await db.query(`SELECT id,period_from,period_to,model,prompt_version,evidence_ids,feedback,feedback_reason,feedback_comment,review_status,review_note,created_at,feedback_at FROM ai_insight_runs WHERE feedback='needs_work' ORDER BY feedback_at DESC LIMIT 100`)).rows;
}
export async function reviewFeedback(db,actor,id,body){
 bodyObject(body,['status','note']);check(['reviewed','resolved'].includes(body.status)&&typeof body.note==='string'&&body.note.trim().length>=5&&body.note.length<=2000,400,'Choose a review outcome and describe the action taken');
 return transaction(db,async tx=>{
  const r=await tx.query("UPDATE ai_insight_runs SET review_status=$1,review_note=$2,reviewed_by=$3,reviewed_at=NOW() WHERE id=$4 AND feedback='needs_work' RETURNING id",[body.status,body.note.trim(),actor.id,id]);
  check(r.rowCount===1,404,'Feedback not found');
  await tx.query("INSERT INTO ai_feedback_events(run_id,actor_id,event_type,details) VALUES($1,$2,'review',$3::jsonb)",[id,actor.id,JSON.stringify(body)]);
  return {saved:true};
 });
}
