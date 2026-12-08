import {useState} from 'react'
import {useAction,useQuery} from './hooks'
import {Feedback,Field,QueryState,Refresh} from './components'
import {FleetEstimateSummary} from './OwnFleetRates'
import {label,purchaseOrderText,timeLabel} from './model'

export default function ProjectFleetCosts({api,user,request,draft,batchId}) {
  const action=useAction()
  const params=new URLSearchParams({request_id:request.id,...(batchId?{batch_id:batchId}:{})})
  const [cursor,setCursor]=useState('')
  if(cursor)params.set('after',cursor)
  const query=useQuery(api,'/project-fleet-costs?'+params)
  if(request.delivery_type!=='PROJECT')return null
  async function submit(){
    await action.run(async()=>{
      await api.request(`/requests/${request.id}/project-fleet-costs`,{
        method:'POST',body:{allocation_id:draft.id,allocation_version:draft.version},
      })
      setCursor('');query.reload()
    })
  }
  const eligible=draft?.details.transport_mode==='INTERNAL'&&draft.details.fleet_estimate&&request.status==='APPROVED'
  return <section className="quotation-panel">
    <h3>Project / Event own-fleet cost approval</h3>
    <p>{request.requires_project_cost_approval
      ?'Logistics submits the saved Internal plan and estimate for Management approval before confirming the booking.'
      :'This earlier request retains its original approval requirements. Cost approval is available for a saved Internal plan.'}</p>
    <Feedback {...action}/>
    {user.role==='LOGISTICS'&&eligible&&<button className="secondary" type="button" disabled={action.busy} onClick={submit}>Submit saved cost for Management approval</button>}
    {!eligible&&<p className="hint">Complete the request approvals and save an Internal allocation with its own-fleet estimate, vehicle and driver first.</p>}
    <Refresh onClick={query.reload}/>
    <QueryState query={query}>
      {query.data?.approvals.map(cost=><CostReview key={cost.id} api={api} user={user} cost={cost} onChanged={query.reload}/>)}
      {query.data&&!query.data.approvals.length&&<p>No cost approval submitted.</p>}
    </QueryState>
    <div className="allocation-actions">
      <button type="button" className="text-button" disabled={!cursor||query.loading} onClick={()=>setCursor('')}>Latest records</button>
      <button type="button" className="text-button" disabled={!query.data?.next_after||query.loading} onClick={()=>setCursor(query.data.next_after)}>Older records</button>
    </div>
  </section>
}

export function ProjectFleetCostQueue({api,user,onOpen}) {
  const [cursor,setCursor]=useState('')
  const query=useQuery(api,'/project-fleet-costs'+(cursor?'?after='+cursor:''))
  return <section className="panel form-panel">
    <h2>Project / Event own-fleet costs awaiting approval</h2>
    <Refresh onClick={query.reload}/>
    <QueryState query={query}>{query.data?.approvals.map(cost=><CostReview key={cost.id} api={api} user={user} cost={cost} onChanged={query.reload} onOpen={onOpen}/>)}
      {query.data&&!query.data.approvals.length&&<p>No pending cost approvals.</p>}
    </QueryState>
    <div className="allocation-actions">
      <button className="text-button" disabled={!cursor||query.loading} onClick={()=>setCursor('')}>Latest records</button>
      <button className="text-button" disabled={!query.data?.next_after||query.loading} onClick={()=>setCursor(query.data.next_after)}>Older records</button>
    </div>
  </section>
}

function CostReview({api,user,cost,onChanged,onOpen}) {
  const action=useAction(),scope=cost.scope_snapshot,plan=scope.plan,request=scope.request
  async function decide(event) {
    event.preventDefault()
    const decision=event.nativeEvent.submitter?.value,remarks=new FormData(event.currentTarget).get('remarks')
    await action.run(async()=>{
      await api.request(`/project-fleet-costs/${cost.id}/decision`,{method:'POST',body:{decision,remarks}})
      onChanged()
    })
  }
  return <details className="history-entry">
    <summary>Cost #{cost.id} · DF-{String(cost.delivery_request_id).padStart(4,'0')} · RM {cost.amount_rm} · {label(cost.status)}</summary>
    <Feedback {...action}/>
    <p>{request.customer_name} · {request.delivery_address}<br/>SO {request.so_number??'—'} · PO {purchaseOrderText(request)} · DO {scope.batch?.do_number??'Legacy request'}</p>
    <p>Vehicle {scope.vehicle?.plate_number} · {scope.vehicle?.vehicle_type} · Driver {scope.driver?.full_name}<br/>
      Start {timeLabel(plan.scheduled_start)} · Work end {timeLabel(plan.work_end)}<br/>
      Arrival {timeLabel(plan.confirmed_arrival)} · Return buffer {plan.buffer_minutes} minutes<br/>
      Manpower {plan.manpower_count??'Not specified'} · Equipment {plan.equipment_notes??'Not specified'}</p>
    {request.project_details&&<p>Site {request.project_details.site_name} · Access {timeLabel(request.project_details.access_start)} – {timeLabel(request.project_details.access_end)}</p>}
    <p>{scope.batch?.weight_kg??request.shipment_weight_kg} kg · Packages {(scope.batch?.packages??request.packages??[]).map(p=>`${p.quantity} × ${p.unit}`).join(', ')}</p>
    <FleetEstimateSummary estimate={plan.fleet_estimate}/>
    <p>Submitted by {cost.creator_name} · {timeLabel(cost.created_at)}</p>
    {cost.decider_name&&<p>Decision by {cost.decider_name} · {timeLabel(cost.decided_at)} · {cost.decision_remarks}</p>}
    {cost.used_schedule_id&&<p>Booked as schedule #{cost.used_schedule_id}.</p>}
    {onOpen&&<button className="text-button" type="button" onClick={()=>onOpen(cost.delivery_request_id)}>Open request</button>}
    {user.role==='MANAGEMENT'&&cost.status==='PENDING'&&<form onSubmit={decide}>
      <Field label="Decision remarks / rejection reason"><textarea name="remarks" maxLength={1000} rows={2}/></Field>
      <div className="allocation-actions">
        <button className="primary" value="APPROVED" disabled={action.busy||String(cost.created_by)===String(user.id)}>Approve cost</button>
        <button className="danger" value="REJECTED" disabled={action.busy}>Reject cost</button>
      </div>
    </form>}
  </details>
}
