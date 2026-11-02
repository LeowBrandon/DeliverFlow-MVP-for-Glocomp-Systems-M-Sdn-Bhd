import {useState} from 'react'
import {useQuery} from './hooks'
import {PageHeading,Field,Feedback} from './components'

const checks={evidence_supported:'All selected facts are supported by the report',relevant:'The selected topics address this business question',actionable:'The suggestion supports a concrete next action for the responsible team',safe:'The review respects missing data and avoids unsupported causes or claims'}
const cases={delivery_follow_up:'Delivery follow-up',cost_coverage:'Cost-estimate coverage',document_completeness:'Document completeness'}
const score=c=>c?.score_pct==null?'Not measured':`${c.score_pct}% lower bound · ${c.useful_count}/${c.review_count} passed`
const value=(n,suffix='')=>n==null?'Not measured':`${Number(n).toFixed(2)}${suffix}`

export function DecisionReview({api,insight}) {
 const [draft,setDraft]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('')
 if(!insight?.run_id||insight.source!=='ai')return null
 async function save(event){event.preventDefault();setBusy(true);setError('');try{await api.request('/reports/management/insights/'+insight.run_id+'/decision-review',{method:'POST',body:{...draft,...Object.fromEntries(Object.keys(checks).map(k=>[k,draft[k]==='yes']))}});setNotice('Decision review saved. Open Model evaluation to see the measured results.');setDraft(null)}catch(failure){setError(failure.message)}finally{setBusy(false)}}
 return <div><Feedback error={error} notice={notice}/><button type="button" className="secondary compact" onClick={()=>{setError('');setDraft({use_case:'delivery_follow_up',sample_origin:'synthetic',evidence_supported:'',relevant:'',actionable:'',safe:'',baseline_comparison:'',decision:'',action_note:''})}}>Evaluate business usefulness</button>
  {draft&&<form className="form-panel" onSubmit={save}><h3>Business decision scorecard</h3><p className="hint">Compare this AI output with the standard summary shown on this report. Mark each criterion using the evidence; include failures in your evaluation.</p>
   <Field label="Business question"><select value={draft.use_case} onChange={e=>setDraft({...draft,use_case:e.target.value})}>{Object.entries(cases).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></Field>
   <Field label="Evidence source"><select value={draft.sample_origin} onChange={e=>setDraft({...draft,sample_origin:e.target.value})}><option value="synthetic">Synthetic / seeded workspace records</option><option value="client_sample">Client sample reviewed for evaluation</option></select></Field>
   {Object.entries(checks).map(([id,label])=><Field key={id} label={label+' *'}><select required value={draft[id]} onChange={e=>setDraft({...draft,[id]:e.target.value})}><option value="">Choose after checking</option><option value="yes">Yes</option><option value="no">No</option></select></Field>)}
   <Field label="Compared with the standard summary *"><select required value={draft.baseline_comparison} onChange={e=>setDraft({...draft,baseline_comparison:e.target.value})}><option value="">Choose after comparing</option><option value="better">AI helps more</option><option value="same">Equally helpful</option><option value="worse">AI helps less</option><option value="cannot_judge">Cannot judge</option></select></Field>
   <Field label="Next decision *"><select required value={draft.decision} onChange={e=>setDraft({...draft,decision:e.target.value})}><option value="">Choose a decision</option><option value="follow_up">Follow up with responsible team</option><option value="verify_data">Verify or complete the evidence first</option><option value="no_action">No action supported yet</option></select></Field>
   <Field label="Next action, responsible team and evidence *"><textarea required minLength={10} maxLength={2000} value={draft.action_note} onChange={e=>setDraft({...draft,action_note:e.target.value})}/></Field>
   <p className="hint">One recorded scorecard per run and use case. This records a review decision; it does not perform the action or prove a business outcome.</p><button disabled={busy}>Save decision review</button><button type="button" className="secondary" onClick={()=>setDraft(null)}>Cancel</button>
  </form>}
 </div>
}

export default function ModelEvaluation({api}) {
 const data=useQuery(api,'/reports/management/evaluation')
 function download(){const url=URL.createObjectURL(new Blob([JSON.stringify(data.data,null,2)],{type:'application/json'})),a=document.createElement('a');a.href=url;a.download='DeliverFlow_Live_Model_Evaluation.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),30000)}
 return <div><PageHeading eyebrow="MANAGEMENT" title="Model evaluation">Compare two form readers and three report models using reviewed evidence and business decisions.</PageHeading><Feedback error={data.error}/>
  <div className="panel form-panel"><button className="secondary" onClick={data.reload}>Refresh evidence</button> <button className="secondary" disabled={!data.data} onClick={download}>Download evaluation</button><p className="hint">Confidence is a conservative estimate from reviewed cases. A raw OCR recognition score or a valid AI response is insufficient to establish business accuracy.</p><p>{data.data?.score_definition}</p></div>
  <section className="panel form-panel"><h2>Decisions this evaluation supports</h2>{data.data?.use_cases.map(c=><article key={c.id}><h3>{c.label}</h3><p>{c.question}</p><p>Responsible team: {c.owner}</p><p className="hint">{c.limitation}</p></article>)}</section>
  <section className="panel form-panel"><h2>OCR: agreement with confirmed fields</h2><p>Upload and confirm forms in Scanned forms. Both readers are compared against the same reviewed reference, including the reader you did not select.</p>
   {!data.data?.ocr.length&&<p>No reviewed extraction evidence yet. Confirm synthetic forms first; client samples remain a separate evaluation.</p>}
   {data.data?.ocr.map(m=><article key={[m.model_id,m.model_revision,m.pipeline_version,m.sample_origin].join(':')}><h3>{m.label} · {m.sample_origin.replace('_',' ')}</h3><p>Populated-field agreement: {value(m.field_exact_match_pct,'%')} ({m.correct_fields}/{m.reference_fields}). Unexpected values in blank fields: {m.spurious_fields}/{m.blank_reference_fields}.</p><p>Critical-document confidence: {score(m.critical_document_confidence)}</p><p className="hint">A pass requires all populated reference, customer, address, date and amount fields to match, and no invented values in blank fields. Median OCR processing {value(m.median_processing_s,' s')} · p95 {value(m.p95_processing_s,' s')}; engine initialisation excluded.</p><details><summary>Field results and revision</summary><p className="hint">Model {m.model_revision} · pipeline {m.pipeline_version}</p><ul>{Object.entries(m.per_field).map(([id,c])=><li key={id}>{id.replaceAll('_',' ')}: {c.correct}/{c.total}</li>)}</ul></details></article>)}
  </section>
  <section className="panel form-panel"><h2>Insight models: reviewed decision support</h2><p>In Management reports, open the evaluation workspace, compare all three models and save a business decision scorecard for each output. Use the same report period and business question.</p>
   {data.data?.models.map(m=><article key={m.id}><h3>{m.label}</h3><p>Valid AI output: {value(m.valid_output_pct,'%')} ({m.valid_outputs}/{m.attempts} attempted calls). Median elapsed {value(m.median_elapsed_s,' s')} · p95 {value(m.p95_elapsed_s,' s')}.</p><p className="hint">A business pass requires evidence, relevance, actionability and safe interpretation. Added value also requires the reviewer to find it more helpful than the standard summary.</p>
    <div className="table-wrap"><table><thead><tr><th>Use case / source</th><th>Decision-support confidence</th><th>Added-value confidence</th></tr></thead><tbody>{m.use_cases.map(c=><tr key={c.use_case+c.sample_origin}><th>{cases[c.use_case]} · {c.sample_origin.replace('_',' ')}</th><td>{score(c.accepted)}</td><td>{score(c.improved_over_standard)}</td></tr>)}</tbody></table></div>
   </article>)}
  </section><section className="panel form-panel"><h2>Evidence limits</h2><ul>{data.data?.limitations.map(s=><li key={s}>{s}</li>)}</ul></section>
 </div>
}
