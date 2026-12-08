import CostReport from './CostReport'
import { useEffect, useRef, useState } from 'react'
import { Empty, Feedback, Field, PageHeading } from './components'
import { reportPreset, reportValue } from './managementReportModel'
import './managementReports.css'
import OutsourcingReport from './OutsourcingReport'
import DeliveryPerformance from './DeliveryPerformance'

export default function ManagementReports({api}) {
  const [period, setPeriod] = useState(() => reportPreset('month'))
  const [region, setRegion] = useState('')
  const [result, setResult] = useState(null), [busy, setBusy] = useState('')
  const [error, setError] = useState(''), [notice, setNotice] = useState('')
  const sequence = useRef(0)
  useEffect(() => () => { sequence.current++ }, [])
  function changePeriod(next) {
    sequence.current++; setPeriod(next); setResult(null); setError(''); setNotice(''); setBusy('')
  }
  async function perform(label, work) {
    const current = ++sequence.current
    setBusy(label); setError(''); setNotice('')
    try {
      const commit = await work()
      if (sequence.current === current) commit()
    } catch (failure) {
      if (sequence.current === current) setError(failure.message)
    } finally {
      if (sequence.current === current) setBusy('')
    }
  }
  function load(generate = false) {
    setResult(null)
    perform(generate ? 'Preparing insights' : 'Loading report', async () => {
      const scope = region.trim() ? {...period, region: region.trim()} : period
      const data = await api.request(generate ? '/reports/management/insights' : `/reports/management?${new URLSearchParams(scope)}`, generate ? {method: 'POST', body: scope, timeoutMs: 45000} : {})
      return () => setResult(data)
    })
  }
  function rate(rating) {
    perform('Saving feedback', async () => {
      await api.request(`/reports/management/insights/${result.insight.run_id}/feedback`, {method: 'POST', body: {rating}})
      return () => setNotice(rating === 'useful' ? 'Marked useful. Thank you.' : 'Marked for improvement. Thank you.')
    })
  }
  function exportReport(format) {
    perform(`Exporting ${format==='pdf'?'PDF':'Excel'}`,async()=>{
      const blob=await api.download(`/reports/management/export/${format}`,{...result.report.period,snapshot_id:result.report.snapshot_id})
      return ()=>{const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=`DeliverFlow-${result.report.period.from}-${result.report.period.to}.${format}`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)}
    })
  }
  const report = result?.report, insight = result?.insight
  return <div className="management-reports">
    <PageHeading eyebrow="MANAGEMENT" title="Delivery Reports">Review delivery figures and the topics that need your attention.</PageHeading>
    <Feedback error={error} notice={notice}/>
    <form className="panel form-panel report-filter" onSubmit={event => {event.preventDefault(); load()}}>
      <div className="report-presets" aria-label="Report period presets">{[['today', 'Today'], ['week', 'Last 7 days'], ['month', 'Month to date']].map(([key, label]) => <button className="secondary compact" type="button" key={key} disabled={!!busy} onClick={() => changePeriod(reportPreset(key))}>{label}</button>)}</div>
      <div className="report-dates">
        <Field label="From"><input type="date" value={period.from} max={period.to || undefined} required disabled={!!busy} onChange={event => changePeriod({...period, from: event.target.value})}/></Field>
        <Field label="To"><input type="date" value={period.to} min={period.from || undefined} required disabled={!!busy} onChange={event => changePeriod({...period, to: event.target.value})}/></Field>
        <Field label="State / region"><input value={region} placeholder="All regions" maxLength={100} disabled={!!busy} onChange={event => {setRegion(event.target.value); changePeriod(period)}}/></Field>
        <button className="primary" disabled={!!busy}>Load report</button>
      </div>
      <p className="hint">Enter a state or region name as recorded on the request, such as Johor. Request metrics use requested dates. Scheduled deliveries use scheduled start dates. Dates are inclusive in Malaysia time.</p>
    </form>
    <p className="report-progress" role="status" aria-live="polite">{busy ? `${busy}…` : ''}</p>
    {!report && !busy && <div className="panel"><Empty title="Choose a period to start">Load the report to see recorded figures and a standard summary. AI-assisted insights are available when a model service is connected.</Empty></div>}
    {report && <>
      <div className="report-snapshot"><h2>{report.period.from} – {report.period.to}</h2><p className="hint">{report.period.region ?? 'All regions'} · Updated {new Date(report.generated_at).toLocaleString('en-MY', {timeZone: 'Asia/Kuala_Lumpur'})} MYT</p></div>
      <div className="allocation-actions"><button type="button" className="secondary" disabled={!!busy} onClick={()=>exportReport('pdf')}>Export PDF</button><button type="button" className="secondary" disabled={!!busy} onClick={()=>exportReport('xlsx')}>Export Excel</button></div>
      <div className="stat-grid">{['eligible_requests', 'pending_approval', 'approved_unscheduled', 'estimated_cost_rm'].map(id => {
        const metric = report.metrics.find(item => item.id === id)
        return <a className="stat-card report-metric" href={`#metric-${id}`} key={id}><span>{metric.label}</span><strong>{reportValue(metric)}</strong><small>View definition</small></a>
      })}</div>
      {report.metrics.find(metric => metric.id === 'eligible_requests').value === 0 && <div className="info-strip">No eligible requests with a requested date in this period. Outsourcing uses scheduled start dates and may show different totals. Draft, rejected and cancelled requests remain visible in the evidence table.</div>}
      {report.costs&&<CostReport data={report.costs}/>}
      {report.outsourcing&&<OutsourcingReport key={report.snapshot_id} data={report.outsourcing}/>}
      {report.performance&&<DeliveryPerformance key={report.snapshot_id} data={report.performance}/>}
      <section className="panel form-panel report-review" aria-labelledby="management-review-title">
        <div className="report-review-heading"><div><span className="eyebrow">{insight.source === 'ai' ? 'AI-ASSISTED INSIGHTS' : 'STANDARD SUMMARY'}</span><h2 id="management-review-title">Topics to review</h2></div><button className="primary" disabled={!!busy} onClick={() => load(true)}>Generate AI insights</button></div>
        <p className="hint">{insight.message}{insight.cached ? ' Reused for this same report snapshot.' : ''}</p>
        <ol className="report-observations">{insight.observations.map(item => <li key={item.metric_id}><a href={`#metric-${item.metric_id}`}><strong>{item.fact}</strong></a><p>{item.suggested_action}</p></li>)}</ol>
        <div className="info-strip">Advisory only. Management reviews the evidence and decides what to do. This report cannot change requests, approvals or schedules.</div>
        {insight.run_id && <div className="report-feedback"><span>Was this summary useful?</span><button className="secondary compact" disabled={!!busy} onClick={() => rate('useful')}>Useful</button><button className="secondary compact" disabled={!!busy} onClick={() => rate('needs_work')}>Needs work</button></div>}
      </section>
      <section className="panel form-panel report-notes"><h2>How to read this report</h2><ul>{report.limitations.map(line => <li key={line}>{line}</li>)}</ul></section>
      <section className="panel"><div className="panel-heading"><div><h2>Report evidence</h2><p>Figures are calculated by the backend. AI only selects review topics.</p></div></div>
        <div className="table-wrap"><table><thead><tr><th scope="col">Metric</th><th scope="col">Value</th><th scope="col">Definition</th></tr></thead><tbody>{report.metrics.map(metric => <tr id={`metric-${metric.id}`} key={metric.id}><th scope="row">{metric.label}</th><td>{reportValue(metric)}</td><td>{metric.definition}</td></tr>)}</tbody></table></div>
        <p className="hint report-reference">Report reference: {report.snapshot_id}</p>
      </section>
    </>}
  </div>
}
