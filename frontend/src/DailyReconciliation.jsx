import {useEffect,useState} from 'react'
import {useQuery} from './hooks'
import {PageHeading,Field,Feedback} from './components'
import {malaysiaDate,timeLabel,label} from './model'
import './dailyReconciliation.css'

function download(name,data,type='application/json'){
 const url=URL.createObjectURL(new Blob([data],{type})),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),30000)
}
const cell=value=>{let s=String(value??'');if(/^[=+@\-\t\r]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"'}
export function FollowupPanel({api,day,onOpen,onChanged}){
 const q=useQuery(api,'/reports/daily?'+new URLSearchParams({date:day})),[draft,setDraft]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false)
 useEffect(()=>{const timer=setInterval(q.reload,30000);return()=>clearInterval(timer)},[q.reload])
 async function save(event){event.preventDefault();setBusy(true);setError('');try{await api.request('/reports/daily/retry-date/'+encodeURIComponent(draft.job_key),{method:'POST',body:{date:draft.date,note:draft.note,expected_schedule_id:draft.source_schedule_id}});setDraft(null);q.reload();onChanged?.()}catch(e){setError(e.message)}finally{setBusy(false)}}
 return <section className="panel form-panel followup-panel"><h2>Incomplete deliveries to follow up</h2><Feedback error={error||q.error}/><p className="hint">Outstanding items appear automatically from the next calendar day and remain visible until planned or completed. Logistics confirms a departure, driver and capacity. An agreed customer date takes priority.</p>
  {!q.loading&&!q.data?.followups.length&&<p>No outstanding follow-up is due by {day}.</p>}
  {q.data?.followups.map(f=><article key={f.job_key}><h3>{f.do_number||'DO not recorded'} · {f.customer_name}</h3><p>Due {f.due_date} · {f.date_basis==='CUSTOMER_AGREED'?'Agreed with customer':'Automatic next-day follow-up'}</p><p>{f.reason}</p>{f.needs_attempt_reconciliation&&<p className="info-strip">The previous booking has no closed outcome. Confirm the status with the driver. A planned booking can be undone with a recorded reason before rebooking.</p>}
   {f.retry_note&&<p>Agreement: {f.retry_note}</p>}<button className="secondary compact" onClick={()=>setDraft({...f,date:f.due_date<malaysiaDate()?malaysiaDate():f.due_date,note:''})}>Record agreed retry date</button>{onOpen&&<button className="secondary compact" onClick={()=>onOpen(f.request_id,'Follow-up due '+f.due_date+'. '+f.reason)}>Open request and plan</button>}
  </article>)}
  {draft&&<form className="form-panel screen-only" onSubmit={save}><h3>Customer-agreed follow-up date</h3><Field label="Agreed retry date"><input type="date" required min={malaysiaDate()} value={draft.date} onChange={e=>setDraft({...draft,date:e.target.value})}/></Field><Field label="Customer agreement and responsible team"><textarea required minLength={5} maxLength={2000} value={draft.note} onChange={e=>setDraft({...draft,note:e.target.value})}/></Field><button disabled={busy}>Save agreed date</button><button type="button" className="secondary" onClick={()=>setDraft(null)}>Cancel</button></form>}
 </section>
}

export default function DailyReconciliation({api,user,onOpen}){
 const [day,setDay]=useState(malaysiaDate),[frozen,setFrozen]=useState(null),[error,setError]=useState(''),[notice,setNotice]=useState('')
 const report=useQuery(api,'/reports/daily?'+new URLSearchParams({date:day})),snapshots=useQuery(api,user.role==='DRIVER'?null:'/reports/daily/snapshots?'+new URLSearchParams({date:day}))
 useEffect(()=>{if(frozen)return;const timer=setInterval(report.reload,30000);return()=>clearInterval(timer)},[frozen,report.reload])
 const data=frozen?.report??report.data,canManage=user.role!=='DRIVER'&&!frozen
 async function snapshot(){setError('');try{const r=await api.request('/reports/daily/snapshots',{method:'POST',body:{date:day}});setNotice('Snapshot '+r.id+' saved. Existing snapshots remain unchanged.');snapshots.reload()}catch(e){setError(e.message)}}
 async function selectSnapshot(value){setError('');if(!value){setFrozen(null);return}try{setFrozen(await api.request('/reports/daily/snapshots/'+value))}catch(e){setError(e.message)}}
 async function returned(driver){setError('');try{await api.request('/reports/daily/driver-return',{method:'POST',body:{date:day,driver_key:driver.driver_key,note:user.role==='DRIVER'?'Driver reported return':'Staff cross-checked driver return'}});report.reload();setNotice('Return confirmation recorded.')}catch(e){setError(e.message)}}
 function csv(){const columns=['DO Number','Request','Customer','Items / packages','Driver','Status','Failure reason','Follow-up date'];const lines=data.rows.map(r=>[r.do_number,r.request_number,r.customer_name,r.items_summary,r.assigned_driver,label(r.status),r.failure_reason||r.driver_notes,r.followup?.due_date]);download('DeliverFlow_End_Of_Day_'+day+'.csv','\uFEFF'+[columns,...lines].map(row=>row.map(cell).join(',')).join('\r\n'),'text/csv;charset=utf-8')}
 return <div className="daily-reconciliation"><PageHeading eyebrow={user.role==='DRIVER'?'DRIVER':'OPERATIONS'} title={user.role==='DRIVER'?'My daily delivery manifest':'End-of-day reconciliation'}>Cross-check deliveries, DO numbers, driver activity and outstanding follow-ups from recorded data.</PageHeading><Feedback error={error||report.error||snapshots.error} notice={notice}/>
  <div className="panel form-panel screen-only daily-toolbar"><Field label="Reconciliation date"><input type="date" value={day} onChange={e=>{setDay(e.target.value);setFrozen(null)}}/></Field><button className="secondary" onClick={report.reload}>Refresh live records</button>
   {user.role!=='DRIVER'&&<Field label="Saved reconciliation"><select value={frozen?.id??''} onChange={e=>selectSnapshot(e.target.value)}><option value="">Live records</option>{snapshots.data?.snapshots.map(s=><option key={s.id} value={s.id}>Snapshot {s.id} · {timeLabel(s.created_at)}</option>)}</select></Field>}
   {canManage&&<button disabled={day>malaysiaDate()||!data} onClick={snapshot}>Save snapshot</button>}
   <button className="secondary" disabled={!data} onClick={()=>window.print()}>Print / Save PDF</button><button className="secondary" disabled={!data} onClick={csv}>Export CSV</button><button className="secondary" disabled={!data} onClick={()=>download('DeliverFlow_Reconciliation_'+day+'.json',JSON.stringify(data,null,2))}>Export evidence</button>
  </div>
  {data&&<><h2>{day} · Malaysia time · {frozen?'Saved snapshot '+frozen.id:'Live reconciliation'}</h2><p className="hint">Recorded as of {timeLabel(data.as_of)}. Generated {timeLabel(data.generated_at)}. {user.role==='DRIVER'?'Only your assigned deliveries are included.':'Delivery batches and repeated attempts are counted separately.'}</p>
   <div className="stat-grid">{[['jobs','Delivery jobs'],['do_numbers','DO numbers'],['completed','Recorded complete'],['incomplete','Incomplete'],['followups','Due follow-ups'],['driver_returns_unconfirmed','Return unconfirmed']].map(([id,name])=><div className="stat-card" key={id}><span>{name}</span><strong>{data.summary[id]}</strong></div>)}</div>
   <section className="panel form-panel"><h2>Delivery cross-check</h2><div className="table-wrap"><table><thead><tr><th>DO / request</th><th>Customer / items</th><th>Assigned driver</th><th>Status</th><th>POD</th><th>Exception / next step</th></tr></thead><tbody>{data.rows.map(r=><tr key={r.job_key}><td><strong>{r.do_number||'DO not recorded'}</strong><div>{r.request_number}</div><small>{r.so_number||'SO not recorded'}</small></td><td>{r.customer_name}<div className="hint">{r.items_summary}</div></td><td>{r.assignment_is_previous?'Previous: ':''}{r.assigned_driver}<div className="hint">{r.vehicle||'Vehicle not recorded'}</div></td><td>{label(r.status)}<div className="hint">{r.attempts_today} attempt(s) today</div></td><td>{r.pod_recorded?'Outcome recorded':'Not recorded'}<div className="hint">{r.pod_media_count} media item(s)</div></td><td>{r.failure_reason||r.driver_notes||'—'}{r.followup&&<div>Follow-up: {r.followup.due_date}</div>}{r.next_scheduled_start&&<div>Next booking: {timeLabel(r.next_scheduled_start)}</div>}{onOpen&&<button className="secondary compact screen-only" onClick={()=>onOpen(r.request_id)}>Open request</button>}</td></tr>)}</tbody></table></div>{!data.rows.length&&<p>No delivery jobs in this daily view.</p>}</section>
   <section className="panel form-panel"><h2>Driver return cross-check</h2>{data.drivers.map(d=><article key={d.driver_key}><h3>{d.driver_name}</h3><p>{d.assigned_jobs} jobs · {d.attempts} attempts · {d.completed_attempts} recorded complete · {label(d.return_status)}</p>{d.return_report&&<p className="hint">Return reported {timeLabel(d.return_report.reported_at)}</p>}{!frozen&&d.return_status==='NOT_CONFIRMED'&&day<=malaysiaDate()&&<button className="secondary compact screen-only" onClick={()=>returned(d)}>Confirm driver has returned</button>}</article>)}</section>
   <section className="panel form-panel"><h2>Actions before closing the day</h2><ul>{data.actions.map(a=><li key={a}>{a}</li>)}</ul></section>
   {canManage&&<FollowupPanel key={day} api={api} day={day} onOpen={onOpen} onChanged={report.reload}/>}
   <details className="panel form-panel"><summary>Definitions and limits</summary><ul>{data.limitations.map(s=><li key={s}>{s}</li>)}</ul></details>
  </>}
 </div>
}
