import {useState} from 'react'
import {useAction} from './hooks'
import {Field,Feedback} from './components'
import {dateLabel,timeLabel,label} from './model'
import AllocationPanel from './AllocationPanel'

export default function BatchPanel({api,user,detail,reload,preview,onPreview}) {
  const batches=detail.batches ?? [],request=detail.request,action=useAction()
  const [plan,setPlan]=useState(()=>batches.map(b=>({do_number:b.do_number,weight_kg:b.weight_kg,requested_date:b.requested_date,preferred_run:b.preferred_run ?? 'MORNING',quantities:(request.packages ?? []).map((p,i)=>b.packages.find(q=>q.package_index===i)?.quantity ?? 0)})))
  const [reason,setReason]=useState('Logistics delivery plan')
  const editable=user.role==='LOGISTICS'&&request.status==='APPROVED'&&!detail.schedules.length
  const operational=['LOGISTICS','MANAGEMENT','ADMIN'].includes(user.role)
  function add(){setPlan([...plan,{do_number:'',weight_kg:'',requested_date:request.requested_date,preferred_run:request.preferred_run ?? 'MORNING',quantities:(request.packages ?? []).map(()=>0)}])}
  function edit(index,field,value){setPlan(plan.map((b,i)=>i===index?{...b,[field]:value}:b))}
  async function save(e){e.preventDefault();await action.run(async()=>{
    await api.request(`/requests/${request.id}/batches`,{method:'PUT',body:{approval_instance_id:detail.approval_instance.id,expected_batch_ids:batches.map(b=>b.id),reason,batches:plan.map(b=>({...b,weight_kg:Number(b.weight_kg),quantities:b.quantities.map(Number)}))}});reload()
  })}
  return <section className="panel form-panel"><h2>Delivery batches & DO numbers</h2><p>Overall delivery: <strong>{label(detail.fulfilment_status)}</strong>. Approval status is shown separately. Each batch has its own DO and POD; a failed attempt is retried under the same batch.</p><Feedback {...action}/>
    {!batches.length&&<p>{request.requires_batch_plan?'Logistics must plan every package and enter a DO before scheduling.':'Legacy request: no batch DO was recorded. Existing delivery history is preserved.'}</p>}
    {editable&&<details open={!batches.length}><summary>{batches.length?'Revise unused delivery plan':'Create delivery plan'}</summary><form onSubmit={save}>
      <p className="hint">Allocate all package counts and the approved {request.shipment_weight_kg} kg exactly once. Batch weight must cover its package gross weight. Different dates are allowed; Normal deliveries depart at 10 AM or 3 PM. An attempted batch keeps its DO and quantities.</p>
      {plan.map((b,i)=><div className="history-entry" key={i}><h3>Batch {i+1}</h3><div className="form-grid">
        <Field label="DO Number *"><input required maxLength={100} value={b.do_number} onChange={e=>edit(i,'do_number',e.target.value)}/></Field>
        <Field label="This batch weight (kg) *"><input required type="number" min="0.01" step="0.01" value={b.weight_kg} onChange={e=>edit(i,'weight_kg',e.target.value)}/></Field>
        <Field label="Batch delivery date *"><input required type="date" value={b.requested_date} onChange={e=>edit(i,'requested_date',e.target.value)}/></Field>
        {request.delivery_type==='NORMAL'&&<Field label="Departure"><select value={b.preferred_run} onChange={e=>edit(i,'preferred_run',e.target.value)}><option value="MORNING">10:00 AM</option><option value="AFTERNOON">3:00 PM</option></select></Field>}
        {(request.packages ?? []).map((p,j)=><Field key={j} label={`Type ${j+1}: ${p.unit} · ${p.gross_weight_kg} kg each · ${p.quantity} total`}><input type="number" min="0" max={p.quantity} step="1" required value={b.quantities[j]} onChange={e=>edit(i,'quantities',b.quantities.map((q,k)=>k===j?e.target.value:q))}/></Field>)}
      </div><button type="button" className="text-button" onClick={()=>setPlan(plan.filter((_,j)=>i!==j))}>Remove unconfirmed batch</button></div>)}
      <button type="button" className="secondary" disabled={plan.length>=50} onClick={add}>Add delivery batch</button>
      <Field label="Reason *"><textarea required maxLength={1000} value={reason} onChange={e=>setReason(e.target.value)}/></Field>
      <button className="primary" disabled={action.busy||!plan.length}>Save batch plan & notify requester</button>
      {batches.length>0&&<button type="button" className="secondary" disabled={action.busy} onClick={()=>action.run(async()=>{await api.request(`/requests/${request.id}/batches`,{method:'DELETE',body:{reason}});setPlan([]);reload()})}>Remove unused plan to correct the request</button>}
    </form></details>}
    {batches.map(b=><article key={b.id} className="history-entry"><h3>Batch {b.batch_number} · DO {b.do_number} · {label(b.delivery_status)}</h3><p>{b.weight_kg} kg · {b.packages.map(p=>`${p.quantity} × ${p.unit}`).join(', ')} · {dateLabel(b.requested_date)}{b.preferred_run&&` · ${b.preferred_run==='MORNING'?'10:00 AM':'3:00 PM'}`}</p>{b.scheduled_start&&<p>Latest attempt: {timeLabel(b.scheduled_start)} – {timeLabel(b.scheduled_end)}</p>}
      {operational&&request.status==='APPROVED'&&b.delivery_status!=='COMPLETED'&&<AllocationPanel api={api} user={user} batchId={b.id} detail={{...detail,request:{...request,requested_date:b.requested_date,preferred_run:b.preferred_run,shipment_weight_kg:b.weight_kg},schedules:detail.schedules.filter(s=>String(s.batch_id)===String(b.id))}} reload={reload} preview={preview} onPreview={onPreview}/>}
    </article>)}
  </section>
}
