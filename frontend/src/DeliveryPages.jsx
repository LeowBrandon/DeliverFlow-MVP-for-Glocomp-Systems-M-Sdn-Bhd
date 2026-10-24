import BatchPanel from './BatchPanel'
import { DestinationDetails, PackageEditor, PackageSummary } from './BusinessDetails'
import ResourceEditor from './ResourceEditor'
import PodMedia from './PodMedia'
import AllocationPanel from './AllocationPanel'
import PriorityReview from './PriorityReview'
import { SharedTripAssignment } from './Availability'
import { useState } from 'react'
import { useAction, useQuery } from './hooks'
import { Badge, Empty, Feedback, Field, Icon, PageHeading, QueryState, Refresh } from './components'
import { dateLabel, deliveryPayload, filterRequests, canManageResources, isOperational, isRequester, label, malaysiaDate, money, packageGrossWeight, packagingPayload, roleNames, timeLabel } from './model'

export function RequestTable({rows, onOpen, emptyText = 'New delivery requests will appear here.'}) {
  if (!rows.length) return <Empty>{emptyText}</Empty>
  return <div className="table-wrap request-overview"><table><thead><tr><th>Request / Customer</th><th>Delivery location</th><th>SO / PO</th><th>DO / Delivery arrangements</th><th>Approval / Delivery progress</th><th><span className="sr-only">Action</span></th></tr></thead><tbody>{rows.map(r => <tr key={r.id}>
    <td data-label="Request / Customer"><button className="record-link" onClick={() => onOpen(r.id)}>{r.customer_name}</button><small className="cell-note">DF-{String(r.id).padStart(4,'0')}</small>{r.urgency==='URGENT'&&<small className="cell-note">Urgent</small>}</td>
    <td data-label="Delivery location">{r.delivery_zone||'Zone not recorded'}<small className="cell-note">{r.delivery_address?.slice(0,80)||'Address not recorded'}</small>{r.delivery_address?.length>80&&<details><summary>Full address</summary>{r.delivery_address}</details>}</td>
    <td data-label="Order references"><span className="cell-note">SO: {r.so_number??'Not recorded (legacy)'}</span><span className="cell-note">PO: {r.po_number??'Not provided'}</span></td>
    <td data-label="DO / Delivery arrangements">{r.batches?.length>0?<details open={r.batches.length===1}><summary>{r.batches.length} delivery batch{r.batches.length===1?'':'es'}</summary>{r.batches.map(b=><div className="history-entry" key={b.id}><strong>DO {b.do_number}</strong><small className="cell-note">Batch {b.batch_number} · {label(b.delivery_status)}</small><small className="cell-note">{b.scheduled_start?timeLabel(b.scheduled_start):dateLabel(b.requested_date)}{!b.scheduled_start&&b.preferred_run&&(' · '+(b.preferred_run==='MORNING'?'10:00 AM':'3:00 PM'))}</small></div>)}</details>:<><span>{r.legacy_schedules?.length?'DO not recorded (legacy)':'DO pending'}</span><small className="cell-note">Requested: {dateLabel(r.requested_date)}{r.preferred_run&&(' · '+(r.preferred_run==='MORNING'?'10:00 AM':'3:00 PM'))}</small></>}</td>
    <td data-label="Approval / Delivery progress"><Badge value={r.status}/><small className="cell-note">{label(r.fulfilment_status??'NOT_SCHEDULED')}</small></td><td data-label="Details"><button className="text-button" onClick={()=>onOpen(r.id)}>View <Icon name="arrow" size={15}/></button></td>
  </tr>)}</tbody></table></div>
}

export function Dashboard({api, user, navigate, onOpen}) {
  const query = useQuery(api, '/requests', 'requests')
  const rows = query.data ?? []
  const cards = [{name: isRequester(user.role) ? 'My requests' : 'Delivery requests', value: rows.length, icon: 'list'},
    {name: 'Awaiting approval', value: rows.filter(r => r.status === 'PENDING').length, icon: 'clock'},
    {name: 'Approved', value: rows.filter(r => r.status === 'APPROVED').length, icon: 'check'},
    {name: 'Rejected', value: rows.filter(r => r.status === 'REJECTED').length, icon: 'calendar'}]
  return <><PageHeading eyebrow="YOUR WORKSPACE" title="Delivery overview" action={<Refresh onClick={query.reload} disabled={query.loading}/>}>Welcome, {user.full_name.split(' ')[0]}. Here are the delivery requests you can access.</PageHeading>
    <QueryState query={query}><div className="stat-grid">{cards.map(c => <div className="stat-card" key={c.name}><span className="stat-icon"><Icon name={c.icon}/></span><span>{c.name}</span><strong>{c.value}</strong></div>)}</div>
      <div className="departure-strip"><Icon name="clock" size={18}/><span>Normal delivery departures</span><strong>10:00 AM</strong><strong>3:00 PM</strong><small>Malaysia time · Subject to approval and scheduling</small></div>
      <div className="panel"><div className="panel-heading"><div><h2>Recent requests</h2><p>Customer, destination, SO / PO / DO and delivery progress at a glance.</p></div><button className="text-button" onClick={() => navigate('records')}>View all <Icon name="arrow" size={16}/></button></div><RequestTable rows={[...rows].reverse().slice(0, 6)} onOpen={onOpen}/></div>
      <div className="quick-grid">{isRequester(user.role) ? <><button className="quick-card" onClick={() => navigate('normal')}><Icon name="clock"/><strong>Normal delivery</strong><span>Request a 10:00 AM or 3:00 PM departure.</span><Icon name="arrow"/></button><button className="quick-card" onClick={() => navigate('project')}><Icon name="truck"/><strong>Project / Event delivery</strong><span>Request a delivery with flexible scheduling.</span><Icon name="arrow"/></button></> : <><button className="quick-card" onClick={() => navigate('approvals')}><Icon name="check"/><strong>Approval queue</strong><span>Review pending requests and approval requirements.</span><Icon name="arrow"/></button><button className="quick-card" onClick={() => navigate('planning')}><Icon name="calendar"/><strong>Planning</strong><span>Assign resources to approved delivery requests.</span><Icon name="arrow"/></button></>}</div>
    </QueryState></>
}

export function Records({api, onOpen}) {
  const query = useQuery(api, '/requests', 'requests')
  const [filters, setFilters] = useState({search: '', status: '', type: '', date: ''})
  const update = (key, value) => setFilters(f => ({...f, [key]: value}))
  const rows = filterRequests(query.data ?? [], filters)
  return <><PageHeading eyebrow="SHARED RECORDS" title="Delivery records" action={<Refresh onClick={query.reload} disabled={query.loading}/>}>Search requests, track approvals and inspect delivery history.</PageHeading>
    <div className="panel"><div className="filter-bar"><Field label="Search"><input placeholder="Customer, location, DF, SO, PO or DO number" value={filters.search} onChange={e => update('search', e.target.value)}/></Field>
      <Field label="Delivery type"><select value={filters.type} onChange={e => update('type', e.target.value)}><option value="">All delivery types</option><option value="NORMAL">Normal</option><option value="PROJECT">Project / Event</option></select></Field>
      <Field label="Approval status"><select value={filters.status} onChange={e => update('status', e.target.value)}><option value="">All statuses</option>{['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'DRAFT'].map(s => <option key={s}>{s}</option>)}</select></Field>
      <Field label="Requested date"><input type="date" value={filters.date} onChange={e => update('date', e.target.value)}/></Field>
    </div><div className="filter-footer"><span>{rows.length} matching request{rows.length === 1 ? '' : 's'}</span><div className="inline-actions"><button className="text-button" onClick={() => update('date', malaysiaDate())}>Today</button><button className="text-button" onClick={() => setFilters({search: '', status: '', type: '', date: ''})}>Clear filters</button></div></div>
      <QueryState query={query}><RequestTable rows={[...rows].reverse()} onOpen={onOpen} emptyText="No requests match your filters."/></QueryState>
    </div></>
}

export function NewRequest({api, type, onCreated, initial = {}, correction, onCancel}) {
  const action = useAction()
  const [run, setRun] = useState(initial.preferred_run ?? 'MORNING')
  const [manualWeight,setManualWeight]=useState(initial.shipment_weight_kg ?? '')
  async function submit(e) {
    e.preventDefault()
    const body = deliveryPayload(new FormData(e.currentTarget), type)
    await action.run(async () => {
      const saved = await api.request(correction ? `/requests/${correction.requestId}/correct` : '/requests', {method: 'POST', body:correction ? {request:body,reason:new FormData(e.currentTarget).get('correction_reason'),approval_instance_id:correction.instanceId} : body})
      onCreated(saved.request.id)
    })
  }
  return <>{onCancel && <button className="text-button back-button" onClick={onCancel}>← Cancel correction</button>}<PageHeading eyebrow={correction ? `CORRECT DF-${String(correction.requestId).padStart(4,'0')}` : "NEW REQUEST"} title={type === 'NORMAL' ? 'Normal delivery' : 'Project / Event delivery'}>{type === 'NORMAL' ? 'Choose a fixed departure run. Logistics assigns the vehicle after approval.' : 'For longer deliveries, events and installations. Logistics sets the delivery interval after approval.'}</PageHeading>
    <form className="panel form-panel" onSubmit={submit}><Feedback {...action}/><div className="section-heading"><span className="section-number">01</span><div><h2>Customer & destination</h2><p>Provide the details needed to review and plan the delivery.</p></div></div>
      <div className="form-grid"><Field label="SO Number *" hint="One sales order can have multiple delivery requests."><input name="so_number" required maxLength={100} defaultValue={initial.so_number ?? ''} placeholder="Sales order number"/></Field><Field label="PO Number (optional)"><input name="po_number" maxLength={100} defaultValue={initial.po_number ?? ''} placeholder="Purchase order number, if available"/></Field><Field label="Customer name *"><input name="customer_name" required maxLength={200} defaultValue={initial.customer_name ?? ''} autoComplete="organization" placeholder="Customer / company name"/></Field><Field label="Contact name"><input name="customer_contact_name" maxLength={150} defaultValue={initial.customer_contact_name ?? ''} autoComplete="name" placeholder="Person in charge"/></Field>
        <Field label="Delivery address *" wide><textarea name="delivery_address" required maxLength={2000} rows={2} defaultValue={initial.delivery_address ?? ''} autoComplete="street-address" placeholder="Full delivery address and access information"/></Field>
        <Field label="Contact phone"><input name="customer_contact_phone" type="tel" maxLength={30} defaultValue={initial.customer_contact_phone ?? ''} autoComplete="tel" placeholder="e.g. +60…"/></Field></div>
      <DestinationDetails api={api} initial={initial}/><p className="hint">Logistics completes package types, quantities, dimensions and packaging weights during review.</p><div className="section-heading divided"><span className="section-number">02</span><div><h2>Delivery requirements</h2><p>Declared shipment details are reviewed by the approval team.</p></div></div>
      <div className="form-grid"><Field label="Requested date *"><input name="requested_date" type="date" required defaultValue={initial.requested_date ?? malaysiaDate()}/></Field><Field label="Estimated total shipment weight (kg) *" hint="Your estimate is used for pricing, approval rules and vehicle capacity checks."><input name="shipment_weight_kg" value={manualWeight} onChange={e=>setManualWeight(e.target.value)} type="number" required min="0.01" max="99999999.99" step="0.01" placeholder="Total declared weight"/></Field>
        <Field label="Shipment size"><select name="shipment_size" defaultValue={initial.shipment_size ?? ''}><option value="">Select if known</option>{['SMALL', 'MEDIUM', 'LARGE'].map(s => <option key={s}>{s}</option>)}</select></Field><Field label="Requested vehicle type"><input name="requested_vehicle_type" defaultValue={initial.requested_vehicle_type ?? ''} maxLength={50} placeholder="Optional, e.g. VAN"/></Field>
        <p className="hint">Logistics or Management decides priority and urgency during review. Describe any timing requirements in the instructions below.</p>
      </div>{type === 'NORMAL' && <fieldset className="run-fieldset"><legend>Preferred departure *</legend><div className="run-options">{[['MORNING', '10:00 AM', 'Morning run'], ['AFTERNOON', '3:00 PM', 'Afternoon run']].map(([value, time, name]) => <label className={`run-option ${run === value ? 'selected' : ''}`} key={value}><input type="radio" name="preferred_run" value={value} checked={run === value} onChange={() => setRun(value)}/><Icon name="clock"/><span><strong>{time}</strong><small>{name} · Malaysia time</small></span></label>)}</div><p className="hint">A selected run is a preference. Approval and a confirmed vehicle assignment are still required.</p></fieldset>}
      <div className="form-grid"><Field label="Requirements / site instructions" wide><textarea name="requirements" defaultValue={initial.requirements ?? ''} maxLength={5000} rows={3} placeholder="Loading access, special handling or event requirements"/></Field></div>
      {correction && <><div className="info-strip"><Icon name="lock"/><p>You are correcting the same request number. Saving returns it to Pending for fresh approval. Earlier decisions and delivery details remain in its history.</p></div><Field label="Reason for correction *"><textarea name="correction_reason" required maxLength={1000} rows={2} placeholder="e.g. Wrong departure selected, or missing delivery zone"/></Field></>}
      <div className="info-strip"><Icon name="lock"/><p>The estimate is calculated by the server using Management’s pricing. Submission creates an approval workflow; it does not reserve a vehicle.</p></div>
      <div className="form-footer"><span>Fields marked * are required.</span><button className="primary" disabled={action.busy}>{action.busy ? 'Saving…' : correction ? 'Save correction & request approval' : 'Submit delivery request'}<Icon name="arrow" size={17}/></button></div>
    </form></>
}

export function ApprovalQueue({api, user, onOpen}) {
  const query = useQuery(api, '/requests', 'requests')
  const pending = (query.data ?? []).filter(r => r.status === 'PENDING')
  return <><PageHeading eyebrow="REVIEW & DECISIONS" title="Approval queue" action={<Refresh onClick={query.reload} disabled={query.loading}/>}>Open a request to review its snapshot requirements. Only a ready {roleNames[user.role]} step can be decided.</PageHeading>
    <div className="panel"><div className="panel-heading"><div><h2>Pending requests <span className="count">{pending.length}</span></h2><p>Earlier approval levels may still be waiting for another team.</p></div></div><QueryState query={query}><RequestTable rows={pending} onOpen={onOpen} emptyText="There are no requests awaiting approval."/></QueryState></div></>
}

function DecisionForm({api, user, detail, reload}) {
  const action = useAction(), [remarks, setRemarks] = useState('')
  const own = String(detail.request.requested_by) === String(user.id)
  const ready = detail.steps.find(s => s.status === 'READY' && s.approver_role === user.role)
  if (detail.request.status !== 'PENDING' || !isOperational(user.role)) return null
  if (!ready || own) {
    const recorded = detail.steps.some(s => s.approver_role === user.role && s.status === 'APPROVED')
    return <div className="info-strip"><Icon name="lock"/><p>{own ? 'You cannot approve your own request.' : recorded ? 'Your approval is recorded. Other required approvals are still pending.' : 'No approval step is ready for your role. Check the required levels above.'}</p></div>
  }
  async function decide(e) {
    e.preventDefault()
    const decision = e.nativeEvent.submitter?.value ?? 'APPROVED'
    if (decision === 'REJECTED' && !remarks.trim()) return action.run(() => { throw new Error('Enter a reason before rejecting this request.') })
    await action.run(async notice => {
      await api.request(`/requests/${detail.request.id}/approvals/${ready.id}`, {method: 'POST', body: {decision, ...(remarks.trim() ? {remarks: remarks.trim()} : {})}})
      notice(`Decision saved: ${label(decision)}.`); reload()
    })
  }
  return <form className="decision-form" onSubmit={decide}><h3>Your decision</h3><p>Level {ready.step_order} · {roleNames[user.role]} approval is ready.</p>{user.role==='LOGISTICS' && !detail.request.packages?.length && <p className="hint">Complete and save Packaging details below to enable approval. You can still reject this request.</p>}{detail.request.priority_review_required && <p className="hint">Awaiting Logistics / Management priority & urgency review. Approval becomes available after that review.</p>}<Feedback {...action}/><Field label="Remarks / rejection reason"><textarea value={remarks} onChange={e => setRemarks(e.target.value)} maxLength={2000} rows={2} placeholder="A reason is required when rejecting"/></Field><div className="inline-actions"><button className="primary" value="APPROVED" disabled={action.busy || detail.request.priority_review_required || (user.role==='LOGISTICS' && !detail.request.packages?.length)}><Icon name="check" size={16}/>{action.busy ? 'Saving…' : 'Approve request'}</button><button className="danger" value="REJECTED" disabled={action.busy}>Reject request</button></div></form>
}

function LogisticsPackaging({api,user,detail,reload}) {
  const [rows,setRows]=useState(detail.request.packages ?? [])
  const action=useAction()
  const editable=user.role==='LOGISTICS' && detail.request.status==='PENDING' && !detail.steps.some(s=>s.approver_role==='LOGISTICS' && s.status==='APPROVED')
  if(!editable) return null
  async function save(e) {
    e.preventDefault()
    await action.run(async()=>{
      await api.request(`/requests/${detail.request.id}/packaging`, {method:'PUT',body:{packages:packagingPayload(rows),expected_packages:detail.request.packages ?? [],approval_instance_id:detail.approval_instance.id,reason:new FormData(e.currentTarget).get('reason')}})
      reload()
    })
  }
  return <form onSubmit={save}><h3>Logistics packaging review</h3><p className="hint">Save packaging before approving. Packaging weights are recorded separately; they do not replace the requester’s estimate or change pricing and reserved capacity.</p><Feedback {...action}/><PackageEditor rows={rows} onChange={setRows}/>{rows.length>0 && <p>Total packaging gross weight: <strong>{packageGrossWeight(rows)} kg</strong></p>}<Field label="Reason for packaging update *"><textarea name="reason" required maxLength={1000} defaultValue="Logistics packaging review" rows={2}/></Field><div className="form-footer"><span>The requester is notified when packaging changes.</span><button className="primary" disabled={action.busy}>{action.busy?'Saving…':'Save packaging'}</button></div></form>
}

function ScheduleForm({api, request, reload, onConfirmed}) {
  return request.delivery_type === 'NORMAL' ? <details className="exclusive-schedule"><summary>Assign to an existing shared trip instead</summary><SharedTripAssignment api={api} request={request} reload={reload} onConfirmed={onConfirmed}/><p className="hint">Confirmation generates a working POD link and UAT notification preview above. No WhatsApp message is sent.</p></details> : <p className="hint">Use Allocate resources above to confirm Internal or Outsourced transport.</p>
}

function UndoScheduleForm({api,schedule,reload}) {
  const action=useAction()
  return <details className="panel-padding"><summary>Undo planned schedule #{schedule.id}</summary><form onSubmit={e=>{e.preventDefault();const reason=new FormData(e.currentTarget).get('reason');action.run(async()=>{await api.request(`/schedules/${schedule.id}/undo`,{method:'POST',body:{reason}});reload()})}}><p className="hint">This releases this delivery’s reservation and keeps its history. For a shared trip, the trip itself still reserves the vehicle; cancel that empty trip separately if needed.</p><Feedback {...action}/><Field label="Reason for undoing this schedule *"><textarea name="reason" required maxLength={1000} rows={2}/></Field><div className="form-footer"><button className="danger" disabled={action.busy}>Undo this planned schedule</button></div></form></details>
}

export function RequestDetail({api, user, requestId, onBack, flash}) {
  const query = useQuery(api, `/requests/${requestId}`), detail = query.data
  const [editing,setEditing]=useState(false)
  const [allocationPreview,setAllocationPreview]=useState(null)
  const active = (detail?.schedules ?? []).filter(s => s.status !== 'CANCELLED')
  if(editing && detail) return <NewRequest api={api} type={detail.request.delivery_type} initial={detail.request} correction={{requestId,instanceId:detail.approval_instance?.id}} onCancel={()=>setEditing(false)} onCreated={()=>{setEditing(false);query.reload()}}/>

  return <><button className="text-button back-button" onClick={onBack}>← Back to requests</button><PageHeading eyebrow={`REQUEST DF-${String(requestId).padStart(4, '0')}`} title={detail?.request.customer_name ?? 'Request details'} action={<Refresh onClick={query.reload} disabled={query.loading}/>}>Delivery information, approval requirements and history.</PageHeading><Feedback notice={flash}/>
    <QueryState query={query}>{detail && <>{!active.length && !detail.batches?.length && detail.request.status!=='CANCELLED' && <div className="correction-actions"><button className="secondary" onClick={()=>setEditing(true)}>Correct request</button><span className="hint">Fix the date, departure, zone or other details on this request. Changes require fresh approval.</span></div>}<div className="detail-summary"><div><span>Approval status</span><Badge value={detail.request.status}/></div><div><span>Delivery type</span><strong>{detail.request.delivery_type === 'PROJECT' ? 'Project / Event' : 'Normal delivery'}</strong></div><div><span>Requested date</span><strong>{dateLabel(detail.request.requested_date)}</strong></div><div><span>Server estimate</span><strong>{money(detail.request.estimated_cost_rm)}</strong></div></div>
      <div className="detail-grid"><section className="panel"><div className="panel-heading"><h2>Delivery information</h2></div><dl className="detail-list"><div><dt>SO Number</dt><dd>{detail.request.so_number ?? 'Not recorded (legacy)'}</dd></div><div><dt>PO Number</dt><dd>{detail.request.po_number ?? 'Not provided'}</dd></div><div><dt>Address</dt><dd>{detail.request.delivery_address}</dd></div><div><dt>Contact</dt><dd>{detail.request.customer_contact_name ?? 'Not provided'}{detail.request.customer_contact_phone && ` · ${detail.request.customer_contact_phone}`}</dd></div><div><dt>Estimated shipment</dt><dd>{detail.request.shipment_weight_kg ?? 'Unknown'} kg · {label(detail.request.shipment_size)}</dd></div><div><dt>Priority / urgency</dt><dd>{label(detail.request.priority)} / {label(detail.request.urgency)}{detail.request.priority_review_required && <small className="cell-note">Awaiting Logistics / Management review</small>}</dd></div><div><dt>Delivery zone</dt><dd>{detail.request.delivery_zone ?? 'Not specified'}</dd></div><div><dt>Vehicle requirement</dt><dd>{detail.request.requested_vehicle_type ?? 'No specific type'}</dd></div>{detail.request.preferred_run && <div><dt>Departure run</dt><dd>{detail.request.preferred_run === 'MORNING' ? '10:00 AM' : '3:00 PM'} Malaysia time</dd></div>}<div><dt>Requirements</dt><dd className="preserve-lines">{detail.request.requirements ?? 'None provided'}</dd></div></dl></section>
      <section className="panel"><div className="panel-heading"><div><h2>Approval workflow</h2><p>{detail.approval_instance?.workflow_name_snapshot ?? 'No approval snapshot'}</p></div></div><div className="timeline">{detail.steps.map(s => <div className={`timeline-step status-${s.status.toLowerCase()}`} key={s.id}><span className="timeline-dot">{s.status === 'APPROVED' ? <Icon name="check" size={13}/> : s.step_order}</span><div><strong>{roleNames[s.approver_role]}</strong><p>Level {s.step_order} · {s.is_required ? 'Required' : 'Optional'}</p></div><Badge value={s.status}/></div>)}</div><div className="panel-padding"><p className="hint">Requirements are preserved from submission. Later workflow edits do not change this approval instance.</p><DecisionForm api={api} user={user} detail={detail} reload={query.reload}/></div></section></div>
      <PriorityReview key={detail.approval_instance?.id} api={api} user={user} detail={detail} reload={query.reload}/><section className="panel form-panel"><h2>Destination & packaging</h2><PackageSummary request={detail.request}/><LogisticsPackaging key={`${detail.request.id}:${detail.request.updated_at}`} api={api} user={user} detail={detail} reload={query.reload}/></section><BatchPanel key={detail.batches?.map(b=>b.id).join(',')} api={api} user={user} detail={detail} reload={query.reload} preview={allocationPreview} onPreview={setAllocationPreview}/>{isOperational(user.role) && !detail.batches?.length && !detail.request.requires_batch_plan && <AllocationPanel api={api} detail={detail} reload={query.reload} preview={allocationPreview} onPreview={setAllocationPreview}/>}<section className="panel"><div className="panel-heading"><div><h2>Schedule & resources</h2><p>Schedule status is separate from approval status.</p></div></div>{detail.schedules.length > 0 && <div className="table-wrap"><table><thead><tr><th>Schedule</th><th>Vehicle / driver</th><th>Start (MYT)</th><th>End (MYT)</th><th>Status</th></tr></thead><tbody>{detail.schedules.map(s => <tr key={s.id}><td>#{s.id}</td><td>{s.transport_mode==='OUTSOURCED'?s.provider_name:`Vehicle #${s.vehicle_id ?? '—'}`}<small className="cell-note">{s.external_driver_name || (s.driver_id ? `Driver #${s.driver_id}` : s.transport_mode==='OUTSOURCED' ? 'Courier / freight' : 'Driver not assigned')}</small></td><td>{timeLabel(s.scheduled_start)}</td><td>{timeLabel(s.scheduled_end)}</td><td><Badge value={s.status}/></td></tr>)}</tbody></table></div>}
        {isOperational(user.role) && active.filter(s=>s.status==='PLANNED').map(s=><UndoScheduleForm key={s.id} api={api} schedule={s} reload={query.reload}/>)}
        {isOperational(user.role) && detail.schedules.map(s=><PodMedia key={s.id} api={api} schedule={s}/>)}
        {!active.length && !detail.batches?.length && !detail.request.requires_batch_plan && (detail.request.status === 'APPROVED' && isOperational(user.role) ? <div className="panel-padding"><ScheduleForm api={api} request={detail.request} reload={query.reload} onConfirmed={result=>setAllocationPreview(result.notification)}/></div> : <div className="panel-padding"><p className="hint">{detail.request.status === 'APPROVED' ? 'Logistics can now assign resources and confirm a schedule.' : ['REJECTED', 'CANCELLED'].includes(detail.request.status) ? `This request is ${detail.request.status.toLowerCase()} and cannot be scheduled.` : 'Scheduling is available after all required approvals are completed.'}</p></div>)}
      </section><section className="panel form-panel"><h2>POD & order references</h2><p className="hint">Order numbers below were captured when each attempt was submitted. They do not change when the request is corrected.</p>{!detail.pods?.length ? <p>No POD submitted yet.</p> : detail.pods.map(p=><div key={p.id} className="history-entry"><strong>POD #{p.id} · Schedule #{p.schedule_id} · {label(p.outcome)}</strong><p>{p.order_snapshot ? <>{p.order_snapshot.request_number} · SO: {p.order_snapshot.so_number ?? 'Not recorded (legacy)'} · PO: {p.order_snapshot.po_number ?? 'Not provided'} · DO: {p.order_snapshot.do_number ?? 'Not recorded (legacy)'}{p.order_snapshot.batch_number&&(' · Batch '+p.order_snapshot.batch_number)}</> : 'Order numbers were not captured for this legacy POD.'}</p><p>{timeLabel(p.submitted_at)}{p.recipient_name && ' · Received by '+p.recipient_name}</p></div>)}</section><section className="panel"><div className="panel-heading"><div><h2>Decision history</h2><p>Recorded by the backend at the time of each decision.</p></div></div>{!detail.history.length ? <Empty title="No decisions yet">Approval decisions will appear here.</Empty> : <div className="table-wrap"><table><thead><tr><th>Decision</th><th>Actor</th><th>Remarks</th><th>Recorded (MYT)</th></tr></thead><tbody>{detail.history.map(h => <tr key={h.id}><td><Badge value={h.decision}/></td><td>User #{h.decided_by}</td><td>{h.remarks ?? '—'}</td><td>{timeLabel(h.decided_at)}</td></tr>)}</tbody></table></div>}</section>
      {(detail.previous_approvals?.length>0 || detail.changes?.length>0) && <section className="panel form-panel"><h2>Request & scheduling history</h2>{detail.previous_approvals?.map(a=><details className="history-entry" key={a.id}><summary>Earlier approval #{a.id} · {a.workflow_name_snapshot} · {label(a.status)}</summary><p>Replaced {timeLabel(a.superseded_at)}. SO: {a.request_snapshot?.so_number ?? 'Not recorded (legacy)'} · PO: {a.request_snapshot?.po_number ?? '—'}. Original date: {dateLabel(a.request_snapshot?.requested_date)} · zone: {a.request_snapshot?.delivery_zone ?? 'Not specified'} · departure: {label(a.request_snapshot?.preferred_run)}. Earlier decisions remain in Decision history above.</p></details>)}{detail.changes?.map((c,i)=><p className="history-entry" key={i}>User #{c.actor_id} · {timeLabel(c.created_at)} · {c.after_value.reason}</p>)}</section>}
    </>}</QueryState></>
}

export function Planning({api, onOpen}) {
  const requests = useQuery(api, '/requests', 'requests'), schedules = useQuery(api, '/schedules', 'pages')
  const [date, setDate] = useState('')
  const active = (schedules.data ?? []).filter(s => s.status !== 'CANCELLED')
  const scheduled = new Set((schedules.data ?? []).filter(s => s.status !== 'CANCELLED').map(s => String(s.delivery_request_id)))
  const queue = (requests.data ?? []).filter(r => ['PENDING','APPROVED'].includes(r.status) && !scheduled.has(String(r.id)))
  const visible = active.filter(s => !date || malaysiaDate(s.scheduled_start) <= date && malaysiaDate(s.scheduled_end) >= date)
  return <><PageHeading eyebrow="LOGISTICS" title="Planning & allocation" action={<Refresh onClick={() => {requests.reload(); schedules.reload()}} disabled={requests.loading || schedules.loading}/>}>Prepare resource drafts for submitted requests. Confirm bookings after all required approvals.</PageHeading>
    <div className="panel"><div className="panel-heading"><div><h2>Requests to plan <span className="count">{queue.length}</span></h2><p>Open a request to save an Internal or Outsourced allocation draft.</p></div></div><QueryState query={requests}><QueryState query={schedules}><RequestTable rows={queue} onOpen={onOpen} emptyText="No pending or approved requests are waiting for allocation."/></QueryState></QueryState></div>
    <div className="panel"><div className="panel-heading"><div><h2>Resource bookings</h2><p>All displayed times are Malaysia time.</p></div><Field label="Schedule date"><input type="date" value={date} onChange={e => setDate(e.target.value)}/></Field></div><QueryState query={schedules}>{!visible.length ? <Empty title="No bookings to show">Try another date or clear the date filter.</Empty> : <div className="table-wrap"><table><thead><tr><th>Request</th><th>Vehicle / driver</th><th>Start (MYT)</th><th>End (MYT)</th><th>Status</th></tr></thead><tbody>{visible.map(s => <tr key={s.id}><td><button className="record-link" onClick={() => onOpen(s.delivery_request_id)}>DF-{String(s.delivery_request_id).padStart(4, '0')}</button></td><td>{s.transport_mode==='OUTSOURCED'?s.provider_name:`Vehicle #${s.vehicle_id}`}<small className="cell-note">{s.driver_id ? `Driver #${s.driver_id}` : 'Driver not assigned'}</small></td><td>{timeLabel(s.scheduled_start)}</td><td>{timeLabel(s.scheduled_end)}</td><td><Badge value={s.status}/></td></tr>)}</tbody></table></div>}</QueryState></div>
  </>
}

export function Resources({api, user}) {
  const vehicles = useQuery(api, '/vehicles'), drivers = useQuery(api, canManageResources(user.role) ? '/config/drivers' : '/drivers'), action = useAction()
  const [selection,setSelection]=useState(null),[resourceNotice,setResourceNotice]=useState('')
  const select=(kind,item,mode='edit')=>{setSelection({kind,item,mode});setResourceNotice('');window.scrollTo(0,0)}
  const driverAction = useAction()
  async function addDriver(e) {
    e.preventDefault()
    const form = e.currentTarget, values = new FormData(form)
    await driverAction.run(async notice => {
      await api.request('/config/drivers', {method:'POST', body:{full_name:values.get('full_name').trim(), email:values.get('email').trim(), phone_number:values.get('phone_number').trim()}})
      form.reset(); notice('Driver added and available for trip assignment.'); drivers.reload()
    })
  }
  async function add(e) {
    e.preventDefault(); const form = e.currentTarget, values = new FormData(form)
    await action.run(async notice => {
      await api.request('/config/vehicles', {method: 'POST', body: {plate_number: values.get('plate_number').trim(), vehicle_type: values.get('vehicle_type').trim(), max_load_kg: Number(values.get('max_load_kg'))}})
      form.reset(); notice('Vehicle added.'); vehicles.reload()
    })
  }
  return <><PageHeading eyebrow="LOGISTICS" title="Resources" action={<Refresh onClick={() => {vehicles.reload(); drivers.reload()}}/>}>Vehicle capacity and drivers available for scheduling.</PageHeading><Feedback notice={resourceNotice}/>{selection && <ResourceEditor key={`${selection.kind}:${selection.item.id}:${selection.mode}`} api={api} selection={selection} onClose={()=>setSelection(null)} onSaved={notice=>{setSelection(null);setResourceNotice(notice);vehicles.reload();drivers.reload()}}/>}<div className="detail-grid"><section className="panel"><div className="panel-heading"><h2>Vehicles</h2></div><QueryState query={vehicles}>{!vehicles.data?.length ? <Empty>No vehicles have been registered.</Empty> : <div className="table-wrap"><table><thead><tr><th>Plate / type</th><th>Capacity</th><th>Status</th>{canManageResources(user.role) && <th>Actions</th>}</tr></thead><tbody>{vehicles.data.map(v => <tr key={v.id}><td><strong>{v.plate_number}</strong><small className="cell-note">{v.vehicle_type}</small></td><td>{v.capacity_confirmed===false ? 'Capacity unconfirmed' : v.max_load_kg==null ? 'Capacity unknown' : `${v.max_load_kg} kg`}</td><td><Badge value={v.is_active ? 'ACTIVE' : 'DISABLED'}/></td>{canManageResources(user.role) && <td><div className="inline-actions"><button className="text-button" aria-label={`Edit vehicle ${v.plate_number}`} onClick={()=>select('vehicles',v)}>Edit</button><button className="text-button" aria-label={`${v.is_active?'Deactivate':'Reactivate'} vehicle ${v.plate_number}`} onClick={()=>select('vehicles',v,'status')}>{v.is_active?'Deactivate':'Reactivate'}</button></div></td>}</tr>)}</tbody></table></div>}</QueryState></section><section className="panel"><div className="panel-heading"><h2>{canManageResources(user.role)?'Drivers':'Active drivers'}</h2></div><QueryState query={drivers}>{!drivers.data?.length ? <Empty title="No active drivers">Driver accounts are provisioned by an authorized operator.</Empty> : <ul className="resource-list">{drivers.data.map(d => <li key={d.id}><span className="avatar small">{d.full_name.slice(0, 1)}</span><div><strong>{d.full_name}</strong>{d.preferred_name && <small>Preferred name: {d.preferred_name}</small>}{d.email && <small>{d.email}</small>}<small>Driver #{d.id} · {d.phone_number ?? 'Phone not provided'}</small></div><Badge value={d.is_active===false?'DISABLED':'ACTIVE'}/>{canManageResources(user.role) && <div className="inline-actions resource-actions"><button className="text-button" aria-label={`Edit driver ${d.full_name}`} onClick={()=>select('drivers',d)}>Edit</button><button className="text-button" aria-label={`${d.is_active?'Deactivate':'Reactivate'} driver ${d.full_name}`} onClick={()=>select('drivers',d,'status')}>{d.is_active?'Deactivate':'Reactivate'}</button></div>}</li>)}</ul>}</QueryState></section></div>
    {canManageResources(user.role) && <form className="panel form-panel" onSubmit={add}><h2>Register a vehicle</h2><p className="hint">Use the actual plate, type and known load capacity.</p><Feedback {...action}/><div className="form-grid three"><Field label="Plate number *"><input name="plate_number" required maxLength={30}/></Field><Field label="Vehicle type *"><input name="vehicle_type" required maxLength={50} placeholder="e.g. VAN"/></Field><Field label="Maximum load (kg) *"><input name="max_load_kg" type="number" required min="0.01" step="0.01" max="99999999.99"/></Field></div><div className="form-footer"><span>Logistics / Management / Admin</span><button className="primary" disabled={action.busy}>{action.busy ? 'Saving…' : 'Add vehicle'}</button></div></form>}
    {canManageResources(user.role) && <form className="panel form-panel" onSubmit={addDriver}><h2>Add a driver</h2><p className="hint">Register the driver's name, email and phone number for delivery and trip assignments.</p><Feedback {...driverAction}/><div className="form-grid"><Field label="Driver full name *"><input name="full_name" required maxLength={150} autoComplete="off"/></Field><Field label="Driver email *"><input name="email" type="email" required maxLength={255} autoComplete="off"/></Field><Field label="Driver phone number *" hint="Include the country code, or enter a Malaysian local number. Example: +60123456789 or 012-3456789."><input name="phone_number" type="tel" required maxLength={30} autoComplete="off" placeholder="+60123456789"/></Field></div><div className="form-footer"><span>Logistics / Management / Admin · Driver access is issued separately.</span><button className="primary" disabled={driverAction.busy}>{driverAction.busy ? 'Adding driver…' : 'Add driver'}</button></div></form>}
  </>
}
