import { useEffect, useRef, useState } from 'react'
import { Empty, Feedback, Field, PageHeading } from './components'
import { reportPreset, reportValue, insightOutcome, comparisonDownload } from './managementReportModel'
import { useQuery } from './hooks'
import './managementReports.css'
import {DecisionReview} from './ModelEvaluation'

export default function ManagementReports({api}) {
  const [period, setPeriod] = useState(() => reportPreset('month'))
  const [result, setResult] = useState(null), [busy, setBusy] = useState('')
  const [runtimeNotice, setRuntimeNotice] = useState('')
  const [error, setError] = useState(''), [notice, setNotice] = useState('')
  const catalog = useQuery(api, '/reports/management/models')
  const [modelChoice, setModelChoice] = useState(''), [evaluation, setEvaluation] = useState(false)
  const choices = (catalog.data?.models || []).filter(model => evaluation || model.eligible)
  const fallbackChoice = evaluation ? catalog.data?.evaluation_default_model_id : catalog.data?.default_model_id
  const modelId = choices.some(model => model.id === modelChoice) ? modelChoice : fallbackChoice || ''
  const [feedbackDraft, setFeedbackDraft] = useState(null)
  const quality = id => catalog.data?.models?.find(model => model.id === id)
  const purpose = id => quality(id)?.business_label || 'Report review'
  const confidence = id => { const c=quality(id)?.confidence; return c?.score_pct == null ? 'Review confidence: not yet measured' : `Conservative review confidence: ${c.score_pct}% · ${c.review_count} reviews` }
  const [ratings, setRatings] = useState({})
  const sequence = useRef(0)
  useEffect(() => {
    if (!busy) return
    let active = true
    const update = () => api.request('/reports/management/models/status').then(state => {
      if (active) setRuntimeNotice(state.message || '')
    }).catch(() => {})
    update()
    const timer = setInterval(update, 2000)
    return () => { active = false; clearInterval(timer) }
  }, [api, busy])
  useEffect(() => () => { sequence.current++ }, [])
  function changePeriod(next) {
    sequence.current++; setPeriod(next); setResult(null); setError(''); setNotice(''); setBusy(''); setRatings({})
  }
  async function perform(label, work) {
    const current = ++sequence.current
    setBusy(label); setRuntimeNotice(''); setError(''); setNotice('')
    try {
      const commit = await work()
      if (sequence.current === current) commit()
    } catch (failure) {
      if (sequence.current === current) setError(failure.message)
    } finally {
      if (sequence.current === current) setBusy('')
    }
  }
  function load(mode = 'report') {
    const generate = mode !== 'report', compare = mode === 'compare'
    const expectedSequence=sequence.current+1
    perform(compare ? 'Comparing all three models, one at a time' : generate ? 'Preparing insights' : 'Loading report', async () => {
      const path = compare ? '/reports/management/insights/compare' : generate ? '/reports/management/insights' : '/reports/management?' + new URLSearchParams(period)
      let data
      if (generate) {
        const standard=await api.request('/reports/management?'+new URLSearchParams(period))
        if(sequence.current===expectedSequence)setResult(standard)
        const job = await api.request('/reports/management/insights/jobs', {method: 'POST', body: {...period, evaluation, mode: compare ? 'compare' : 'single', ...(compare ? {} : {model_id: modelId})}})
        const deadline = Date.now() + (compare ? 1200000 : 360000)
        for (;;) {
          const state = await api.request('/reports/management/insights/jobs/' + job.id)
          if (state.status === 'complete') { data = state.result; break }
          if (state.status === 'failed') throw new Error(state.error || 'Model request failed. Try again.')
          if (Date.now() >= deadline) throw new Error('The model is taking too long. Check the Colab runtime and try again.')
          await new Promise(resolve => setTimeout(resolve, 1500))
        }
      } else data = await api.request(path)
      return () => {setResult(data); setRatings({})}
    })
  }
  function rate(rating, runId = result.insight.run_id, label = 'Summary', details = {}) {
    if (rating === 'needs_work' && !details.reason) { setFeedbackDraft({runId,label,reason:'missing_topic',comment:''}); return }
    perform('Saving feedback', async () => {
      await api.request('/reports/management/insights/' + runId + '/feedback', {method: 'POST', body: {rating,...details}})
      return () => {
        setNotice(label + (rating === 'useful' ? ': marked useful. Thank you.' : ': marked for improvement. Thank you.'))
        setRatings(current => ({...current, [runId]: rating})); setFeedbackDraft(null); catalog.reload()
      }
    })
  }
  function downloadComparison() {
    const blob = new Blob([JSON.stringify(comparisonDownload(result), null, 2)], {type: 'application/json'})
    const url = URL.createObjectURL(blob), link = document.createElement('a')
    link.href = url; link.download = 'deliverflow-model-comparison-' + result.report.period.from + '.json'
    document.body.append(link); link.click(); link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 30000)
  }
  const report = result?.report, insight = result?.insight
  return <div className="management-reports">
    <PageHeading eyebrow="MANAGEMENT" title="Management reports">Review delivery figures and the topics that need your attention.</PageHeading>
    <Feedback error={error || catalog.error} notice={notice}/>
    <form className="panel form-panel report-filter" onSubmit={event => {event.preventDefault(); load()}}>
      <div className="report-presets" aria-label="Report period presets">{[['today', 'Today'], ['week', 'Last 7 days'], ['month', 'Month to date']].map(([key, label]) => <button className="secondary compact" type="button" key={key} disabled={!!busy} onClick={() => changePeriod(reportPreset(key))}>{label}</button>)}</div>
      <div className="report-dates">
        <Field label="From"><input type="date" value={period.from} max={period.to || undefined} required disabled={!!busy} onChange={event => changePeriod({...period, from: event.target.value})}/></Field>
        <Field label="To"><input type="date" value={period.to} min={period.from || undefined} required disabled={!!busy} onChange={event => changePeriod({...period, to: event.target.value})}/></Field>
        <button className="primary" disabled={!!busy}>Load report</button>
      </div>
      <p className="hint">Requested delivery dates, inclusive · Malaysia time · Maximum 366 days</p>
    </form>
    <label><input type="checkbox" checked={evaluation} disabled={!!busy} onChange={event => { setEvaluation(event.target.checked);setModelChoice('');setResult(null) }}/> Open evaluation workspace (includes unqualified options)</label>
    {evaluation && <p className="hint">Evaluation only: compare outputs and record feedback. The standard report remains available while AI runs. Options run sequentially; each evaluation has a response deadline, including model loading. Business acceptance remains pending.</p>}
    <p className="report-progress" role="status" aria-live="polite">{busy ? runtimeNotice || `${busy}…` : ''}</p>
    {!report && !busy && <div className="panel"><Empty title="Choose a period to start">Load the report to see recorded figures and a standard summary. AI-assisted insights are available when a model service is connected.</Empty></div>}
    {report && <>
      <div className="report-snapshot"><h2>{report.period.from} – {report.period.to}</h2><p className="hint">Updated {new Date(report.generated_at).toLocaleString('en-MY', {timeZone: 'Asia/Kuala_Lumpur'})} MYT</p></div>
      <div className="stat-grid">{['eligible_requests', 'pending_approval', 'approved_unscheduled', 'estimated_cost_rm'].map(id => {
        const metric = report.metrics.find(item => item.id === id)
        return <a className="stat-card report-metric" href={`#metric-${id}`} key={id}><span>{metric.label}</span><strong>{reportValue(metric)}</strong><small>View definition</small></a>
      })}</div>
      {report.metrics.find(metric => metric.id === 'eligible_requests').value === 0 && <div className="info-strip">No eligible deliveries in this period. Draft, rejected and cancelled requests remain visible in the evidence table.</div>}
      <section className="panel form-panel report-review" aria-labelledby="management-review-title">
        <div className="report-review-heading"><div><span className="eyebrow">{insight.source === 'ai' ? 'AI-ASSISTED INSIGHTS' : 'STANDARD SUMMARY'}</span><h2 id="management-review-title">Topics to review</h2></div></div>
        <div className="report-model-controls">
          <Field label="Report review option"><select value={modelId} disabled={!!busy || catalog.loading || !!catalog.error} onChange={event => setModelChoice(event.target.value)}>
            {!modelId && <option value="">No qualified AI option yet — standard summary available</option>}
            {choices.map(model => <option key={model.id} value={model.id}>{model.business_label}{model.eligible ? '' : ' · evaluation only'}</option>)}
          </select></Field>
          <button className="primary" disabled={!!busy || !modelId || !!catalog.error} onClick={() => load('single')}>Generate review topics</button>
          {(evaluation || choices.length === 3) && <button className="secondary" disabled={!!busy || catalog.data?.comparison_model_ids?.length !== 3} onClick={() => load('compare')}>Compare review options</button>}
        </div>
        {modelId && <><p><strong>{purpose(modelId)}</strong> <small>({quality(modelId)?.label})</small></p><p className="hint">{quality(modelId)?.description}</p><p className="info-strip">{confidence(modelId)}. This describes reviewed usefulness, not the accuracy of this particular answer.</p></>}
        {!evaluation && !choices.length && <p className="info-strip">AI options stay hidden until enough usefulness reviews meet an approved confidence threshold. You can use the standard summary now.</p>}
        {insight.model_label && <p className="report-model-source"><strong>{purpose(insight.model_id)}</strong> <small>({insight.model_label})</small> · {insightOutcome(insight)} · {(insight.elapsed_ms / 1000).toFixed(2)} s</p>}
        <p className="hint">{insight.message}{insight.cached ? ' Reused for this same report snapshot.' : ''}</p>
        <ol className="report-observations">{insight.observations.map(item => <li key={item.metric_id}><a href={`#metric-${item.metric_id}`}><strong>{item.fact}</strong></a><p>{item.suggested_action}</p></li>)}</ol>
        <div className="info-strip">Advisory only. Management reviews the evidence and decides what to do. This report cannot change requests, approvals or schedules.</div>
        {insight.run_id && insight.source === 'ai' && <div className="report-feedback"><span>Was this summary useful?</span><button className="secondary compact" disabled={!!busy} onClick={() => rate('useful')}>Useful</button><button className="secondary compact" disabled={!!busy} onClick={() => rate('needs_work')}>Needs work</button></div>}
        {evaluation && result.baseline && <details open><summary>Standard summary for the same evidence</summary><ol>{result.baseline.observations.map(o=><li key={o.metric_id}><strong>{o.fact}</strong><p>{o.suggested_action}</p></li>)}</ol></details>}
        {evaluation && <DecisionReview key={insight.run_id} api={api} insight={insight}/>}
      </section>
      {result.comparison && <section className="report-comparison" aria-labelledby="comparison-title">
        <div className="report-review-heading"><div><span className="eyebrow">SAME REPORT · THREE MODELS</span><h2 id="comparison-title">Model comparison</h2></div>
          <button className="secondary compact" onClick={downloadComparison}>Download comparison</button></div>
        <p className="hint">Elapsed time includes model loading and validation, excludes report queries and audit writes. It is not a throughput benchmark. Each fallback is labelled below.</p>
        <div className="report-comparison-grid">{result.comparison.results.map(item => <article className="panel form-panel report-model-result" key={item.model_id}>
          <h3>{purpose(item.model_id)}</h3><p className="hint">({item.model_label}) · {confidence(item.model_id)}</p><p className="report-model-outcome"><strong>{insightOutcome(item)}</strong></p>
          <p className="hint">{item.attempted ? 'Provider request made' : 'No new provider request'} · {(item.elapsed_ms / 1000).toFixed(2)} s</p>
          <p className="hint">{item.message}</p>
          <ol className="report-observations">{item.observations.map(observation => <li key={observation.metric_id}>
            <a href={'#metric-' + observation.metric_id}><strong>{observation.fact}</strong></a><p>{observation.suggested_action}</p>
          </li>)}</ol>
          {item.run_id && item.source === 'ai' && <div className="report-feedback"><span>Rate this review</span>
            <button className="secondary compact" disabled={!!busy} aria-pressed={ratings[item.run_id] === 'useful'} onClick={() => rate('useful', item.run_id, item.model_label)}>Useful</button>
            <button className="secondary compact" disabled={!!busy} aria-pressed={ratings[item.run_id] === 'needs_work'} onClick={() => rate('needs_work', item.run_id, item.model_label)}>Needs work</button>
          </div>}
          {evaluation && <DecisionReview key={item.run_id} api={api} insight={item}/>}
        </article>)}</div>
      </section>}
      {feedbackDraft && <form className="panel form-panel" onSubmit={event => {event.preventDefault();rate('needs_work',feedbackDraft.runId,feedbackDraft.label,{reason:feedbackDraft.reason,comment:feedbackDraft.comment})}}>
        <h2>Help improve this review</h2><Field label="What needs work? *"><select required value={feedbackDraft.reason} onChange={event => setFeedbackDraft({...feedbackDraft,reason:event.target.value})}>
          <option value="missing_topic">Important topic missing</option><option value="incorrect">Incorrect or misleading</option><option value="not_helpful">Not helpful for my task</option><option value="unclear">Unclear explanation</option><option value="other">Other issue</option>
        </select></Field><Field label="What was wrong, and what would help? *"><textarea required minLength={5} maxLength={2000} value={feedbackDraft.comment} onChange={event => setFeedbackDraft({...feedbackDraft,comment:event.target.value})}/></Field>
        <p className="hint">Feedback is saved for human review and versioned re-testing. It does not automatically retrain a model.</p><button disabled={!!busy}>Save feedback</button><button type="button" className="secondary" onClick={() => setFeedbackDraft(null)}>Cancel</button>
      </form>}
      <section className="panel form-panel report-notes"><h2>How to read this report</h2><ul>{report.limitations.map(line => <li key={line}>{line}</li>)}</ul></section>
      <section className="panel"><div className="panel-heading"><div><h2>Report evidence</h2><p>Figures are calculated by the backend. AI only selects review topics.</p></div></div>
        <div className="table-wrap"><table><thead><tr><th scope="col">Metric</th><th scope="col">Value</th><th scope="col">Definition</th></tr></thead><tbody>{report.metrics.map(metric => <tr id={`metric-${metric.id}`} key={metric.id}><th scope="row">{metric.label}</th><td>{reportValue(metric)}</td><td>{metric.definition}</td></tr>)}</tbody></table></div>
        <p className="hint report-reference">Report reference: {report.snapshot_id}</p>
      </section>
    </>}
    <FeedbackReview key={JSON.stringify(ratings)} api={api}/>
  </div>
}

function FeedbackReview({api}) {
  const queue=useQuery(api,'/reports/management/insights/feedback')
  const [error,setError]=useState(''),[editing,setEditing]=useState(null),[note,setNote]=useState('')
  async function resolve(event) { event.preventDefault();setError('');try { await api.request('/reports/management/insights/'+editing+'/review',{method:'POST',body:{status:'resolved',note}});setEditing(null);setNote('');queue.reload() } catch(failure){setError(failure.message)} }
  return <details className="panel form-panel"><summary>Feedback review queue</summary><Feedback error={error || queue.error}/><p className="hint">Review reported issues, document corrections and re-test before changing a model or prompt.</p>
    {(queue.data?.feedback || []).map(item => <article key={item.id}><h3>{item.feedback_reason?.replaceAll('_',' ')} · {item.review_status}</h3><p>{item.feedback_comment}</p><p className="hint">{item.period_from?.slice(0,10)} – {item.period_to?.slice(0,10)} · {item.prompt_version}</p>{item.review_note && <p>Review action: {item.review_note}</p>}
      {item.review_status !== 'resolved' && <button className="secondary compact" onClick={() => {setEditing(item.id);setNote('')}}>Record review action</button>}</article>)}
    {!queue.loading && !queue.data?.feedback?.length && <p>No issues reported yet.</p>}
    {editing && <form onSubmit={resolve}><Field label="Correction or re-test action *"><textarea value={note} onChange={event => setNote(event.target.value)} required minLength={5} maxLength={2000}/></Field><button>Save resolution</button></form>}
  </details>
}
