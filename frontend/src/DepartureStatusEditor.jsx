import {useState} from 'react'
import {useAction,useQuery} from './hooks'
import {Feedback,Field,QueryState} from './components'
import {availabilityLabel,availabilityNames,timeLabel} from './model'

export function DepartureStatusEditor({api,day,zone,run,onSaved}) {
  const action=useAction()
  return <details className="departure-status-editor"><summary>Publish status for Sales · {zone}</summary>
    <form onSubmit={e=>{
      e.preventDefault()
      const data=new FormData(e.currentTarget)
      action.run(async notice=>{
        await api.request('/availability/status',{method:'PUT',body:{date:day,run:run.run,delivery_zone:zone,status:data.get('status'),note:data.get('note'),expected_version:run.version,plan_signature:run.plan_signature}})
        notice('Status published for Sales.');onSaved()
      })
    }}>
      <p className="hint">Review resources, route and time windows before publishing. This label does not reserve a vehicle or approve a request. The note is visible to Sales.</p>
      <Feedback {...action}/>
      <Field label="Published status *"><select name="status" defaultValue={run.published_status??'NOT_PLANNED'}>{Object.entries(availabilityNames).map(([value,label])=><option value={value} key={value}>{label}</option>)}</select></Field>
      <Field label="Note for Sales *"><textarea name="note" required maxLength={1000} placeholder="Explain the current availability or what Sales should check."/></Field>
      <button className="primary" disabled={action.busy}>Publish status</button>
      <p className="hint">If the plan changed since you opened it, refresh and review before publishing again.</p>
    </form>
  </details>
}

export function DepartureStatusHistory({api,day,zone,run}) {
  const [open,setOpen]=useState(false)
  const query=useQuery(api,open?`/availability/status/history?${new URLSearchParams({date:day,run,delivery_zone:zone})}`:null)
  return <details onToggle={e=>setOpen(e.currentTarget.open)}><summary>Publication history · {zone}</summary>
    {open&&<QueryState query={query}>{query.data&&<><p className="hint">Latest 50 publications. Earlier records remain in the configuration audit.</p>{!query.data.length&&<p>No status has been published.</p>}
      <ol className="publication-history">{query.data.map(row=><li key={row.id}><strong>{availabilityLabel(row.status)}</strong> · {row.actor_name} · {timeLabel(row.created_at)}<p>{row.note}</p></li>)}</ol></>}</QueryState>}
  </details>
}
