import {purchaseOrderText} from './model'
import {useEffect} from 'react'
import {useQuery} from './hooks'
import {Empty,PageHeading,QueryState,Refresh} from './components'
import {timeLabel} from './model'
import {amendmentValue} from './requestUpdates'

export default function CompletionNotifications({api,onOpen,updates}) {
  const query=useQuery(api,'/notifications','pages')
  useEffect(()=>{const timer=setInterval(query.reload,30000);return ()=>clearInterval(timer)},[query.reload])
  const reload=()=>{query.reload();updates.reload()}
  const combined={loading:query.loading||updates.loading,error:query.error||updates.error,reload}
  const rows=[...(query.data ?? []).map(n=>({...n,kind:'completion'})),...(updates.data ?? []).map(n=>({...n,kind:'amendment'}))].sort((a,b)=>new Date(b.created_at)-new Date(a.created_at))
  return <><PageHeading eyebrow="YOUR UPDATES" title="Request notifications" action={<Refresh onClick={reload} disabled={combined.loading}/>}>Changes to your requests and completed deliveries. Updates every 30 seconds. Amendment notifications are for your information; no confirmation is required.</PageHeading>
    <section className="panel form-panel"><QueryState query={combined}>{!rows.length ? <Empty title="No notifications yet">Updates appear here when the review team changes your request or a driver completes a delivery.</Empty> : rows.map(n=><article className="history-entry" key={`${n.kind}-${n.id}`}>
      <h3>{n.order_snapshot.request_number} · {n.kind==='amendment'?'Request amended':n.order_snapshot.batch_number?'Batch '+n.order_snapshot.batch_number+' completed':'Delivery completed'}</h3>
      <p>SO: <strong>{n.order_snapshot.so_number ?? 'Not recorded (legacy)'}</strong> · Glocomp PO: {purchaseOrderText(n.order_snapshot)}</p>
      {n.kind==='amendment'?<><p>Changed by {n.actor_name} ({n.actor_role}) · {timeLabel(n.created_at)}</p><p><strong>Reason:</strong> {n.reason}</p>
        <div className="table-wrap"><table><thead><tr><th>Changed field</th><th>Before</th><th>After</th></tr></thead><tbody>{n.changes.map(change=><tr key={change.field}><th scope="row">{change.label}</th><td className="preserve-lines">{amendmentValue(change.before,change.field)}</td><td className="preserve-lines">{amendmentValue(change.after,change.field)}</td></tr>)}</tbody></table></div>
        <p className="hint">For your information. No confirmation needed.</p></>:<p>DO: {n.order_snapshot.do_number??'Not recorded (legacy)'} · POD #{n.pod_submission_id} · {timeLabel(n.created_at)}{n.order_snapshot.fulfilment_status&&(' · '+n.order_snapshot.fulfilment_status.replaceAll('_',' ').toLowerCase())}</p>}
      <button type="button" className="text-button" onClick={()=>onOpen(n.delivery_request_id)}>{n.kind==='amendment'?'View request & change history →':'View delivery & POD record →'}</button>
    </article>)}</QueryState></section></>
}
