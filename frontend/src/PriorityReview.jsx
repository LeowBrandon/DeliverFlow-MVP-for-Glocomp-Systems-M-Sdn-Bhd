import {useState} from 'react'
import {useAction} from './hooks'
import {Feedback,Field} from './components'
import {label,timeLabel,canReviewPriority} from './model'

export default function PriorityReview({api,user,detail,reload}) {
  const request=detail.request,action=useAction()
  const [priority,setPriority]=useState(request.priority),[urgency,setUrgency]=useState(request.urgency)
  const editable=!detail.batches?.length && canReviewPriority(user.role) && ['PENDING','APPROVED'].includes(request.status) && !detail.schedules.some(s=>s.status!=='CANCELLED')
  return <section className="panel form-panel"><h2>Priority & urgency review</h2><p><strong>{label(request.priority)} / {label(request.urgency)}</strong> · {request.priority_review_required?'Awaiting Logistics / Management review':request.priority_reviewed_at?`Reviewed · User #${request.priority_reviewed_by} · ${timeLabel(request.priority_reviewed_at)}`:'Historical values; priority review was not recorded'}</p>
    {editable ? <form onSubmit={e=>{e.preventDefault();const reason=new FormData(e.currentTarget).get('reason');action.run(async()=>{await api.request(`/requests/${request.id}/priority`,{method:'PUT',body:{priority,urgency,reason,approval_instance_id:detail.approval_instance.id}});reload()})}}><p className="hint">Logistics and Management can set these values. Saving validates business policies and starts a fresh approval cycle. Earlier decisions remain in history; packaging is preserved.</p><Feedback {...action}/><div className="form-grid"><Field label="Priority"><select value={priority} onChange={e=>setPriority(e.target.value)}>{['LOW','NORMAL','HIGH'].map(v=><option key={v} value={v}>{label(v)}</option>)}</select></Field><Field label="Urgency"><select value={urgency} onChange={e=>setUrgency(e.target.value)}>{['NORMAL','URGENT'].map(v=><option key={v} value={v}>{label(v)}</option>)}</select></Field><Field label="Reason for priority review *" wide><textarea name="reason" required maxLength={1000} defaultValue="Priority review" rows={2}/></Field></div><div className="form-footer"><span>Confirm Normal or adjust the values before approval.</span><button className="primary" disabled={action.busy}>Confirm priority & urgency</button></div></form> : <p className="hint">{!canReviewPriority(user.role)?'Only Logistics or Management can set priority and urgency.':'Priority is locked after batch planning, while a booking is active, or when this request is closed.'}</p>}
  </section>
}
