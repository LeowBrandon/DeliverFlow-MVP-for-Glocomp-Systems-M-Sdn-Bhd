import {purchaseOrderText} from './model'
import {useEffect} from 'react'
import {useQuery} from './hooks'
import {Empty,PageHeading,QueryState,Refresh} from './components'
import {timeLabel,money,statusTitles} from './model'
import {amendmentValue} from './requestUpdates'
import {AffectedBookings} from './VehicleBreakdown'

function StatusNotice({notice,onOpen}) {
  const {details,order_snapshot:order}=notice
  return <article className="history-entry">
    <h3>{order.request_number} · {statusTitles[notice.event_type]}</h3>
    <p>SO <strong>{order.so_number??'Not recorded'}</strong> · Glocomp PO {purchaseOrderText(order)}{order.do_number&&<> · DO <strong>{order.do_number}</strong></>}</p>
    <p>{details.message}</p>
    {details.customer_name&&<p>Customer · {details.customer_name}</p>}
    {details.scheduled_end&&<p>Scheduled End Time (MYT) · {timeLabel(details.scheduled_end)}</p>}
    {details.amount_rm!=null&&<p>{details.cost_kind==='project-fleet-cost'?'Own-fleet cost':'Outsourcing quotation'} #{details.cost_id} · {money(details.amount_rm)}</p>}
    {details.failure_reason&&<p><strong>Failure reason</strong> · {details.failure_reason}</p>}
    {details.remarks&&<p className="preserve-lines"><strong>Remarks</strong> · {details.remarks}</p>}
    <p className="hint">{details.decided_by&&<>Decision by {details.decided_by} · </>}{timeLabel(notice.created_at)} MYT</p>
    <button className="text-button" type="button" onClick={()=>onOpen(notice.delivery_request_id)}>View request →</button>
  </article>
}

export default function CompletionNotifications({api,onOpen,updates,events}) {
  const query=useQuery(api,'/notifications','pages')
  useEffect(()=>{const timer=setInterval(query.reload,30000);return ()=>clearInterval(timer)},[query.reload])
  const reload=()=>{query.reload();updates.reload();events.reload()}
  const combined={loading:query.loading||updates.loading||events.loading,error:query.error||updates.error||events.error,reload}
  const rows=[...(events.data??[]).map(n=>({...n,kind:'status'})),...(query.data ?? []).map(n=>({...n,kind:'completion'})),...(updates.data ?? []).map(n=>({...n,kind:n.amendment_type==='VEHICLE_BREAKDOWN'?'breakdown':'amendment'}))].sort((a,b)=>new Date(b.created_at)-new Date(a.created_at))
  return <><PageHeading eyebrow="YOUR UPDATES" title="Request notifications" action={<Refresh onClick={reload} disabled={combined.loading}/>}>Approval results, delivery updates and completed deliveries. Updates every 30 seconds. Notifications are for your information; no acknowledgement is required.</PageHeading>
    <p className="hint">Shows the latest 100 status notifications and 100 amendment notices, together with completion records. Open a request for its current state.</p>
    <section className="panel form-panel"><QueryState query={combined}>{!rows.length ? <Empty title="No notifications yet">Updates appear here when a request is decided or delivery progress changes.</Empty> : rows.map(n=>n.kind==='status'?<StatusNotice key={`status-${n.id}`} notice={n} onOpen={onOpen}/>:<article className="history-entry" key={`${n.kind}-${n.id}`}>
      <h3>{n.order_snapshot.request_number} · {n.kind==='breakdown'?'Vehicle breakdown':n.kind==='amendment'?'Request amended':n.order_snapshot.batch_number?'Batch '+n.order_snapshot.batch_number+' completed':'Delivery completed'}</h3>
      <p>SO: <strong>{n.order_snapshot.so_number ?? 'Not recorded (legacy)'}</strong> · Glocomp PO: {purchaseOrderText(n.order_snapshot)}</p>
      {n.kind==='breakdown'?<>
        <p>Vehicle <strong>{n.order_snapshot.plate_number}</strong> · Reported by {n.actor_name} · {timeLabel(n.created_at)}</p>
        <p className="preserve-lines">{n.reason}</p>
        <AffectedBookings rows={n.order_snapshot.affected_schedules}/>
        <p className="hint">These bookings were affected at the time of the report. Open the request for the latest schedule.</p>
      </>:n.kind==='amendment'?<><p>Changed by {n.actor_name} ({n.actor_role}) · {timeLabel(n.created_at)}</p><p><strong>Reason:</strong> {n.reason}</p>
        <div className="table-wrap"><table><thead><tr><th>Changed field</th><th>Before</th><th>After</th></tr></thead><tbody>{n.changes.map(change=><tr key={change.field}><th scope="row">{change.label}</th><td className="preserve-lines">{amendmentValue(change.before,change.field)}</td><td className="preserve-lines">{amendmentValue(change.after,change.field)}</td></tr>)}</tbody></table></div>
        <p className="hint">For your information. No confirmation needed.</p></>:<p>DO: {n.order_snapshot.do_number??'Not recorded (legacy)'} · POD #{n.pod_submission_id} · {timeLabel(n.created_at)}{n.order_snapshot.fulfilment_status&&(' · '+n.order_snapshot.fulfilment_status.replaceAll('_',' ').toLowerCase())}</p>}
      <button type="button" className="text-button" onClick={()=>onOpen(n.delivery_request_id)}>{n.kind==='breakdown'?'View request →':n.kind==='amendment'?'View request & change history →':'View delivery & POD record →'}</button>
    </article>)}</QueryState></section></>
}
