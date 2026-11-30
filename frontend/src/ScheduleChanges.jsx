import {useState} from 'react'
import WorkingHoursWarning from './WorkingHoursWarning'
import {purchaseOrderText} from './model'
import {useAction,useQuery} from './hooks'
import {Badge,Feedback,Field,QueryState} from './components'
import {timeLabel} from './model'

function Decision({api,user,change,reload}) {
  const action=useAction()
  if(user.role!=='MANAGEMENT' || change.status!=='PENDING')return null
  if(String(change.requested_by)===String(user.id))return <p className="hint">Another Management user must decide your request.</p>
  return <form onSubmit={e=>{
    e.preventDefault()
    const form=new FormData(e.currentTarget,e.nativeEvent.submitter)
    action.run(async()=>{await api.request(`/schedule-changes/${change.id}/decision`,{method:'POST',body:{decision:form.get('decision'),remarks:form.get('remarks')}});reload()})
  }}><Feedback {...action}/><Field label="Decision remarks *"><textarea name="remarks" required maxLength={1000} rows={2}/></Field><p className="hint">Approval releases this booking and revokes its driver links. Logistics must then confirm a replacement arrangement. A shared trip still reserves its vehicle until separately cancelled when empty.</p><div className="form-footer"><button className="secondary" name="decision" value="REJECTED" disabled={action.busy}>Reject adjustment</button><button className="danger" name="decision" value="APPROVED" disabled={action.busy}>Approve release for reallocation</button></div></form>
}

export function ScheduleChangeQueue({api,user,onOpen,requestId,onChanged}) {
  const query=useQuery(api,`/schedule-changes${requestId?`?request_id=${requestId}`:''}`)
  const reload=()=>{query.reload();onChanged?.()}
  return <section className="panel form-panel"><h2>{requestId?'Schedule adjustment history':'Schedule adjustments awaiting Management'}</h2><QueryState query={query}>{query.data?.length?query.data.map(c=><article className="history-entry" key={c.id}><h3>Schedule #{c.schedule_id} · {c.customer_name}</h3><p>SO: {c.so_number??'Not recorded'} · Glocomp PO: {purchaseOrderText(c)} · <Badge value={c.status}/></p><p>Original: {timeLabel(c.schedule_snapshot.scheduled_start)} – {timeLabel(c.schedule_snapshot.scheduled_end)}</p><p className="preserve-lines"><strong>Reason:</strong> {c.reason}</p><p className="preserve-lines"><strong>Proposed replacement:</strong> {c.proposed_plan}</p><p>Requested by {c.requester_name}{c.decision_remarks&&` · Decision: ${c.decision_remarks}`}</p>{onOpen&&<button className="text-button" onClick={()=>onOpen(c.delivery_request_id)}>Open delivery request</button>}<Decision api={api} user={user} change={c} reload={reload}/></article>):<p className="hint">No schedule adjustments{requestId?' recorded':' awaiting approval'}.</p>}</QueryState></section>
}

function CorrectResources({api,schedule,reload}) {
  const [selectedDriver,setSelectedDriver]=useState(schedule.driver_id??'')
  const action=useAction(),vehicles=useQuery(api,'/vehicles'),drivers=useQuery(api,'/drivers')
  return <details className="panel-padding"><summary>Correct driver / vehicle · schedule #{schedule.id}</summary><form onSubmit={e=>{
    e.preventDefault();const form=new FormData(e.currentTarget)
    action.run(async()=>{await api.request(`/schedules/${schedule.id}/resources`,{method:'PUT',body:{vehicle_id:form.get('vehicle_id'),driver_id:form.get('driver_id'),expected_revision:schedule.resource_revision,reason:form.get('reason')}});reload()})
  }}><p className="hint">Within 30 minutes of booking, before departure and before any driver link is generated. Date and time stay unchanged. Saving checks conflicts before releasing the previous assignment and notifies the requester.</p><Feedback {...action}/><QueryState query={vehicles}><QueryState query={drivers}><div className="form-grid"><Field label="Vehicle *"><select name="vehicle_id" required defaultValue={schedule.vehicle_id??''}><option value="">Choose vehicle</option>{vehicles.data?.map(v=><option value={v.id} key={v.id} disabled={!v.is_active}>{v.plate_number} · {v.vehicle_type}</option>)}</select></Field><Field label="Driver *"><select name="driver_id" required value={selectedDriver} onChange={e=>setSelectedDriver(e.target.value)}><option value="">Choose driver</option>{drivers.data?.map(d=><option value={d.id} key={d.id}>{d.full_name}</option>)}</select></Field><Field label="Correction reason *" wide><textarea name="reason" required maxLength={1000} rows={2}/></Field></div><WorkingHoursWarning driver={drivers.data?.find(row=>String(row.id)===String(selectedDriver))} start={schedule.scheduled_start} end={schedule.scheduled_end}/><button className="primary" disabled={action.busy}>Save resource correction</button></QueryState></QueryState></form></details>
}

function RequestRelease({api,schedule,reload}) {
  const action=useAction()
  return <details className="panel-padding"><summary>Request Management approval · schedule #{schedule.id}</summary><form onSubmit={e=>{
    e.preventDefault();const form=new FormData(e.currentTarget)
    action.run(async()=>{await api.request(`/schedules/${schedule.id}/change-requests`,{method:'POST',body:{expected_revision:schedule.resource_revision,reason:form.get('reason'),proposed_plan:form.get('proposed_plan')}});reload()})
  }}><p className="hint">The original booking remains reserved while Management reviews this request. Approval releases it for Logistics to arrange again; it does not confirm a replacement booking.</p><Feedback {...action}/><Field label="Adjustment reason *"><textarea name="reason" required maxLength={1000} rows={2}/></Field><Field label="Proposed replacement arrangement *" hint="Describe the intended date, time, resources and any other affected order."><textarea name="proposed_plan" required maxLength={1000} rows={3}/></Field><button className="secondary" disabled={action.busy}>Request Management approval</button></form></details>
}

export default function ScheduleChanges({api,user,detail,reload}) {
  if(!['LOGISTICS','MANAGEMENT','ADMIN'].includes(user.role))return null
  return <><section className="panel"><div className="panel-heading"><h2>Correct or adjust a booking</h2></div>{detail.schedules.filter(s=>s.status==='PLANNED').map(s=><div key={`${s.id}:${s.resource_revision}`}>{user.role==='LOGISTICS'&&s.resource_correction_allowed&&<CorrectResources api={api} schedule={s} reload={reload}/>}<RequestRelease api={api} schedule={s} reload={reload}/></div>)}<p className="panel-padding hint">Direct corrections are limited to 30 minutes, before departure, with no driver link or evidence. Shared-trip, outsourced and timing changes require Management approval.</p></section><ScheduleChangeQueue key={detail.schedules.map(s=>`${s.id}:${s.resource_revision}`).join(',')} api={api} user={user} requestId={detail.request.id} onChanged={reload}/></>
}
