import OutsourcingQuotes from './OutsourcingQuotes'
import WorkingHoursWarning from './WorkingHoursWarning'
import ProjectFleetCosts from './ProjectFleetCosts'
import {FleetPricingFields,FleetEstimateSummary} from './OwnFleetRates'
import {reportValue} from './managementReportModel'
import {SharedTripAssignment} from './Availability'
import {useState} from 'react'
import {useAction,useQuery} from './hooks'
import {Feedback,Field,QueryState} from './components'
import {timeLabel,timestamp} from './model'

function Notification({preview}) {
  const [copied,setCopied]=useState(false),[error,setError]=useState('')
  const safeUrl = typeof preview.url === 'string' && /^https?:\/\//i.test(preview.url) ? preview.url : null
  return <div className="allocation-notification"><h3>WhatsApp · UAT simulated</h3><p><strong>No WhatsApp message has been sent.</strong> Copy this working link and send it manually to your test driver.</p><p>To: {preview.recipient_phone} · Expires {timeLabel(preview.expires_at)}</p><Field label="Message preview"><textarea readOnly rows={5} value={preview.message}/></Field><div className="allocation-actions"><button type="button" className="secondary" onClick={async()=>{try{await navigator.clipboard.writeText(preview.message);setCopied(true)}catch{setError('Select the message above and copy it manually.')}}}>{copied?'Copied':'Copy message & link'}</button>{safeUrl && <a className="text-button" href={safeUrl} target="_blank" rel="noreferrer">Open driver POD page ↗</a>}</div><Feedback error={error}/></div>
}
const myt=value=>value ? new Date(+new Date(value)+8*3600000).toISOString().slice(0,16) : ''

function AllocationForm({api,user,detail,draft,onSaved,onConfirmed,batchId}) {
  const request=detail.request,normal=request.delivery_type==='NORMAL',hour=normal ? request.preferred_run==='MORNING'?'10':'15' : '09'
  const [vehicleId,setVehicleId]=useState(draft?.details.vehicle_id ?? ''),[driverId,setDriverId]=useState(draft?.details.driver_id ?? ''),[providerCode,setProviderCode]=useState(draft?.details.provider_code ?? '')
  const [mode,setMode]=useState(draft?.details.transport_mode ?? 'INTERNAL'),[kind,setKind]=useState(draft?.details.external_kind ?? 'DRIVER')
  const vehicles=useQuery(api,'/vehicles'),drivers=useQuery(api,'/drivers'),catalog=useQuery(api,'/business-details'),action=useAction()
  const d=draft?.details ?? {},internal=mode==='INTERNAL'
  const [hoursPlan,setHoursPlan]=useState(null)
  const plan=hoursPlan??{scheduled_start:myt(d.scheduled_start)||`${request.requested_date}T${hour}:00`,work_end:myt(d.work_end)||`${request.requested_date}T${hour==='10'?'12':'17'}:00`,buffer_minutes:d.buffer_minutes??0}
  async function submit(e) {
    e.preventDefault()
    const confirm=e.nativeEvent.submitter?.value==='confirm',f=new FormData(e.currentTarget)
    const value=name=>f.get(name)||null
    const details={transport_mode:mode,external_kind:kind,vehicle_id:value('vehicle_id'),driver_id:value('driver_id'),provider_code:value('provider_code'),provider_confirmed:f.has('provider_confirmed'),outsourcing_reason:value('outsourcing_reason'),outsourcing_reason_category:value('outsourcing_reason_category'),tracking_number:value('tracking_number'),external_driver_name:value('external_driver_name'),external_driver_phone:value('external_driver_phone'),equipment_notes:value('equipment_notes'),permit_status:value('permit_status'),buffer_minutes:Number(f.get('buffer_minutes')),scheduled_start:value('scheduled_start')?timestamp(value('scheduled_start')):null,work_end:value('work_end')?timestamp(value('work_end')):null,confirmed_arrival:value('confirmed_arrival')?timestamp(value('confirmed_arrival')):null}
    if(!normal)details.manpower_count=value('manpower_count')==null?null:Number(value('manpower_count'))
    if(internal&&f.has('fleet_enabled')) details.fleet_pricing={
      origin:'Subang',rate_version:Number(f.get('fleet_rate_version')),tonnage:value('fleet_tonnage'),
      additional_addresses:Number(f.get('fleet_addresses')),attendants:Number(f.get('fleet_attendants')),
    }
    await action.run(async notify=>{
      const saved=await api.request(`/requests/${request.id}/allocation`,{method:'PUT',body:{version:draft?.version ?? 0,approval_instance_id:detail.approval_instance.id,details,...(batchId?{batch_id:batchId}:{})}})
      // Keep the latest version after a failed confirmation, so retry is possible without a stale draft.
      onSaved(saved)
      if(confirm) {
        const result=await api.request(`/requests/${request.id}/allocation/confirm`,{method:'POST',body:{allocation_id:saved.id,version:saved.version}})
        onConfirmed(result)
      } else notify('Draft saved. No resources reserved and no notification sent.')
    })
  }
  return <form onSubmit={submit} onChange={e=>setHoursPlan(Object.fromEntries(new FormData(e.currentTarget)))} className="allocation-form"><Feedback {...action}/><Feedback error={vehicles.error || drivers.error || catalog.error}/>
    <p className="hint">Save a draft during review. Confirm booking reserves resources only after all required approvals. Times are Malaysia time. A Normal delivery starts at its requested departure.</p>
    {draft && String(draft.approval_instance_id)!==String(detail.approval_instance?.id) && <p role="status" className="alert">The request was corrected. Review these details and save against the current approval before confirming.</p>}
    <div className="form-grid">
      <Field label="Transport type"><select value={mode} onChange={e=>setMode(e.target.value)}><option value="INTERNAL">Internal · own fleet</option><option value="OUTSOURCED">Outsourced</option></select></Field>
      {!internal && <Field label="Outsourced arrangement"><select value={kind} onChange={e=>setKind(e.target.value)}><option value="DRIVER">External driver · POD link</option><option value="COURIER">Courier / freight · tracking</option></select></Field>}
      {internal ? <><Field label="Internal vehicle"><select name="vehicle_id" value={vehicleId} onChange={e=>setVehicleId(e.target.value)}><option value="">Select a vehicle</option>{(vehicles.data ?? []).filter(v=>v.is_active).map(v=><option value={v.id} key={v.id} disabled={!v.capacity_confirmed}>{v.plate_number} · {v.vehicle_type} · {v.capacity_confirmed?`${v.max_load_kg} kg`:'Capacity unconfirmed'}</option>)}</select></Field><Field label="Internal driver" hint="An assigned driver with a valid phone number is required to confirm."><select name="driver_id" value={driverId} onChange={e=>setDriverId(e.target.value)}><option value="">Select a driver</option>{(drivers.data ?? []).map(v=><option value={v.id} key={v.id}>{v.preferred_name ?? v.full_name} · {v.phone_number ?? 'Phone missing'}</option>)}</select></Field></> : <>
        <Field label="Transport provider"><select name="provider_code" value={providerCode} onChange={e=>setProviderCode(e.target.value)}><option value="">Select a provider</option>{(catalog.data?.services ?? []).filter(v=>v.code!=='OWN').map(v=><option key={v.code} value={v.code}>{v.provider_name} · {v.category}</option>)}</select></Field>
        <Field label="Provider availability"><label className="allocation-check"><input type="checkbox" name="provider_confirmed" defaultChecked={d.provider_confirmed ?? false}/> Provider has confirmed transport availability</label></Field>
        <Field label="Outsourcing reason category" hint="Choose a category before confirming. Old unclassified records remain unchanged."><select name="outsourcing_reason_category" defaultValue={d.outsourcing_reason_category ?? ''}><option value="">Choose a reason category</option>{(catalog.data?.outsourcing_reason_categories ?? []).map(r=><option key={r.code} value={r.code}>{r.name}</option>)}</select></Field>
        <Field label="Reason for outsourcing / remarks" wide><textarea name="outsourcing_reason" maxLength={1000} defaultValue={d.outsourcing_reason ?? ''}/></Field>
        {kind==='DRIVER' ? <><Field label="External driver name"><input name="external_driver_name" maxLength={150} defaultValue={d.external_driver_name ?? ''}/></Field><Field label="External driver phone" hint="Country code required; no employee account needed."><input name="external_driver_phone" type="tel" maxLength={30} placeholder="+60123456789" defaultValue={d.external_driver_phone ?? ''}/></Field></> : <Field label="Tracking number (if available)"><input name="tracking_number" maxLength={200} defaultValue={d.tracking_number ?? ''}/></Field>}
      </>}
      <Field label="Allocation start (MYT)"><input name="scheduled_start" type="datetime-local" defaultValue={myt(d.scheduled_start)||`${request.requested_date}T${hour}:00`} readOnly={normal&&!batchId}/></Field>
      <Field label="Work end (MYT)"><input name="work_end" type="datetime-local" defaultValue={myt(d.work_end)||`${request.requested_date}T${hour==='10'?'12':'17'}:00`}/></Field>
      <Field label="Confirmed delivery arrival (MYT)"><input name="confirmed_arrival" type="datetime-local" defaultValue={myt(d.confirmed_arrival)||`${request.requested_date}T${hour}:00`}/></Field>
      <Field label="Return / recovery buffer (minutes)" hint="Added once after work end; included in conflict checks."><input name="buffer_minutes" type="number" min="0" max="1440" step="1" defaultValue={d.buffer_minutes ?? 0}/></Field>
      {!normal&&<><p className="hint">Requested manpower: {request.project_details?.requested_manpower??'Not specified'} · Requested equipment: {request.project_details?.requested_equipment??'Not specified'}. Review the site's access window above; the request does not reserve staff or equipment.</p><Field label="Confirmed manpower (people)" hint="Staffing arranged by Logistics. Leave blank if not confirmed."><input name="manpower_count" type="number" min="0" max="9999" step="1" defaultValue={d.manpower_count??''}/></Field></>}
      <Field label="Permit status"><select name="permit_status" defaultValue={d.permit_status ?? 'NOT_REQUIRED'}><option value="NOT_REQUIRED">Not required</option><option value="PENDING">Pending</option><option value="APPROVED">Approved</option></select></Field>
      <Field label="Equipment / handling notes" hint="Record arrangements here. Equipment inventory is not reserved by this field." wide><textarea name="equipment_notes" maxLength={1000} defaultValue={d.equipment_notes ?? ''}/></Field>
    </div>
    {internal&&<WorkingHoursWarning driver={drivers.data?.find(row=>String(row.id)===String(driverId))} start={plan.scheduled_start} end={plan.work_end} buffer={plan.buffer_minutes}/>}
    {internal&&<FleetPricingFields api={api} requestId={request.id} initial={d.fleet_pricing}/>}
    {d.fleet_estimate&&<><p className="hint">Saved allocation estimate</p><FleetEstimateSummary estimate={d.fleet_estimate}/></>}
    <div className="form-footer"><span>{request.status==='APPROVED'?'Ready for final checks.':'Waiting for required approvals; you can save a draft.'}</span><div className="allocation-actions"><button className="secondary" type="submit" value="draft" disabled={action.busy}>Save draft</button><button className="primary" type="submit" value="confirm" disabled={action.busy || request.status!=='APPROVED' || (!internal&&user.role!=='LOGISTICS')}>Confirm booking</button></div></div>
  </form>
}

export default function AllocationPanel({api,user,detail,reload,preview,onPreview,batchId}) {
  const query=useQuery(api,`/requests/${detail.request.id}/allocation`),action=useAction()
  const [saved,setSaved]=useState(null)
  const active=detail.schedules.filter(s=>s.status!=='CANCELLED'),draft=saved ?? query.data?.allocations.find(a=>a.status==='DRAFT'&&String(a.batch_id ?? '')===String(batchId ?? ''))
  const currentPreview=preview && active.some(s=>String(s.id)===String(preview.schedule_id)) ? preview : null
  return <section className="panel form-panel"><div className="panel-heading"><div><h2>Allocate resources</h2><p>Internal fleet or outsourced transport · draft → approval → confirmation</p></div></div><Feedback {...action}/><QueryState query={query}>
    {!active.length && ['PENDING','APPROVED'].includes(detail.request.status) && <AllocationForm api={api} user={user} batchId={batchId} detail={detail} draft={draft} onSaved={setSaved} onConfirmed={result=>{setSaved(null);query.reload();onPreview(result.notification);reload()}}/>}
    {batchId&&!active.length&&detail.request.delivery_type==='NORMAL'&&<SharedTripAssignment api={api} request={detail.request} batchId={batchId} reload={reload} onConfirmed={result=>{setSaved(null);query.reload();onPreview(result.notification)}}/>}
    <OutsourcingQuotes api={api} user={user} request={detail.request} draft={draft} batchId={batchId}/>
    {detail.request.delivery_type==='PROJECT'&&<ProjectFleetCosts key={`${draft?.id}:${draft?.version}`} api={api} user={user} request={detail.request} draft={draft} batchId={batchId}/>}
    {currentPreview && <Notification preview={currentPreview}/>}
    {active.map(s=><div key={s.id} className="allocation-booked"><h3>{s.transport_mode==='OUTSOURCED'?`Outsourced · ${s.provider_name}`:`Internal · Schedule #${s.id}`}</h3><p>{s.external_driver_name || (s.driver_id?`Driver #${s.driver_id}`:'Driver not assigned')}{s.tracking_number && ` · Tracking: ${s.tracking_number}`}</p>
      {query.data?.allocations.filter(a=>String(a.schedule_id)===String(s.id)).map(a=><div key={a.id}><FleetEstimateSummary estimate={a.details.fleet_estimate}/><p>Arrival: {timeLabel(a.details.confirmed_arrival)} · Return buffer: {a.details.buffer_minutes} min · Permit: {a.details.permit_status}</p>{a.details.approved_quote&&<p>Approved quotation #{a.details.approved_quote.id} · {reportValue({unit:'RM',value:a.details.approved_quote.amount_rm})} · Valid until {a.details.approved_quote.valid_until}</p>}{a.details.manpower_count!=null&&<p>Confirmed manpower: {a.details.manpower_count} people</p>}{a.details.equipment_notes && <p>Equipment / handling: {a.details.equipment_notes}</p>}</div>)}
      {['PLANNED','IN_PROGRESS'].includes(s.status) && (s.driver_id || s.external_driver_phone) && <><p className="hint">{query.data?.notifications.some(n=>String(n.schedule_id)===String(s.id))?'UAT simulated notification recorded. No real WhatsApp message sent.':'No UAT notification preview recorded.'} Generating a replacement invalidates the previous driver link.</p><button type="button" className="secondary" disabled={action.busy} onClick={()=>action.run(async()=>{const result=await api.request(`/schedules/${s.id}/notification-preview`,{method:'POST',body:{replace_link:true}});onPreview(result);query.reload()})}>Generate replacement POD link & UAT preview</button></>}
      {s.transport_mode==='OUTSOURCED' && !s.external_driver_phone && <p className="hint">Courier / freight booking: tracking only; no driver POD link or notification.</p>}
    </div>)}
    {(query.data?.allocations ?? []).length>0 && <details className="history-entry"><summary>Allocation history</summary>{query.data.allocations.map(a=><p key={a.id}>#{a.id} · {a.status} · Version {a.version} · User #{a.updated_by} · {timeLabel(a.updated_at)}</p>)}</details>}
  </QueryState></section>
}
