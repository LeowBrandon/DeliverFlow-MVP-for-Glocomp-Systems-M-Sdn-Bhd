import {useEffect} from 'react'
import {useQuery} from './hooks'
import {Empty,PageHeading,QueryState,Refresh} from './components'
import {timeLabel} from './model'

export default function CompletionNotifications({api,onOpen}) {
  const query=useQuery(api,'/notifications','pages')
  useEffect(()=>{const timer=setInterval(query.reload,30000);return ()=>clearInterval(timer)},[query.reload])
  return <><PageHeading eyebrow="YOUR UPDATES" title="Completion notifications" action={<Refresh onClick={query.reload} disabled={query.loading}/>}>Completed deliveries for your requests. Updates every 30 seconds. These are in-app notifications.</PageHeading><section className="panel form-panel"><QueryState query={query}>{!query.data?.length ? <Empty title="No completions yet">A notification appears here when a driver completes one of your deliveries.</Empty> : [...query.data].reverse().map(n=><div className="history-entry" key={n.id}><h3>{n.order_snapshot.request_number} · Delivery completed</h3><p>SO: <strong>{n.order_snapshot.so_number ?? 'Not recorded (legacy)'}</strong> · PO: {n.order_snapshot.po_number ?? 'Not provided'}</p><p>POD #{n.pod_submission_id} · {timeLabel(n.created_at)}</p><button type="button" className="text-button" onClick={()=>onOpen(n.delivery_request_id)}>View delivery & POD record →</button></div>)}</QueryState></section></>
}
