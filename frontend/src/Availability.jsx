import { useEffect, useState } from 'react'
import { useAction, useQuery } from './hooks'
import { Feedback, Field, Icon, PageHeading, QueryState, Refresh } from './components'
import { availabilityBookingCount, availabilityNames, availabilityReason, availabilityStatus, dateLabel, isManager, isOperational, isRequester, malaysiaDate, shiftDate, weekStart, timestamp, timeLabel } from './model'

function StatusBadge({status}) {
  const code=availabilityStatus(status)
  return <span className={`availability-status ${code.toLowerCase()}`} title={availabilityReason(status)}><span aria-hidden="true">{{AVAILABLE:'✓',LIMITED:'!',FULL:'×',UNAVAILABLE:'—',NOT_PLANNED:'…'}[code]}</span> {availabilityNames[code]}</span>
}

function AvailabilitySettings({api,onSaved}) {
  const query=useQuery(api,'/config/availability'),action=useAction()
  return <details className="panel form-panel"><summary>Availability status settings</summary><p className="hint">Management / Admin: show Limited when either remaining load percentage or remaining stops reaches these thresholds. Zero disables that criterion.</p><QueryState query={query}>{query.data && <form onSubmit={e=>{e.preventDefault();const data=new FormData(e.currentTarget);action.run(async notice=>{await api.request('/config/availability',{method:'PUT',body:{limited_load_percent:Number(data.get('percent')),limited_stops:Number(data.get('stops'))}});notice('Availability thresholds saved.');query.reload();onSaved()})}}><Feedback {...action}/><div className="form-grid"><Field label="Limited at remaining load (%)"><input name="percent" type="number" required min="0" max="100" step="1" defaultValue={query.data.limited_load_percent}/></Field><Field label="Limited at remaining stops"><input name="stops" type="number" required min="0" max="1000" step="1" defaultValue={query.data.limited_stops}/></Field></div><button className="primary" disabled={action.busy}>Save status settings</button></form>}</QueryState></details>
}

function TripSetup({api, day, onSaved}) {
  const business=useQuery(api,'/business-details')
  const vehicles = useQuery(api,'/vehicles'), drivers = useQuery(api,'/drivers'), action = useAction()
  async function submit(e) {
    e.preventDefault()
    const form = e.currentTarget, data = new FormData(form)
    await action.run(async () => {
      await api.request('/trips',{method:'POST',body:{date:day,run:data.get('run'),delivery_zone:data.get('zone'),vehicle_id:data.get('vehicle'),driver_id:data.get('driver'),max_stops:Number(data.get('stops')),scheduled_end:timestamp(data.get('end'))}})
      onSaved(); form.reset()
    })
  }
  return <details className="panel form-panel"><summary>Plan a shared trip for {dateLabel(day)}</summary><form onSubmit={submit}><p className="hint">One request counts as one delivery stop. The assigned vehicle and driver are reserved until the end time, including travel back. Use the same zone name as the requests.</p><Feedback {...action}/><Feedback error={vehicles.error || drivers.error}/><div className="form-grid">
    <Field label="Departure *"><select name="run"><option value="MORNING">10:00 AM</option><option value="AFTERNOON">3:00 PM</option></select></Field>
    <Field label="Delivery zone *"><input name="zone" required maxLength={100} list="trip-business-zones" placeholder="e.g. Local"/></Field>
    <datalist id="trip-business-zones">{[...new Set((business.data?.regions ?? []).map(r=>r.delivery_zone))].map(z=><option key={z} value={z}/>)}</datalist><Field label="Vehicle *"><select name="vehicle" required defaultValue=""><option value="">Choose vehicle</option>{(vehicles.data ?? []).filter(v=>v.is_active).map(v=><option value={v.id} key={v.id} disabled={v.capacity_confirmed===false}>{v.plate_number} · {v.vehicle_type} · {v.capacity_confirmed===false ? 'Unconfirmed' : v.max_load_kg ?? 'Unknown'} kg</option>)}</select></Field>
    <Field label="Driver *"><select name="driver" required defaultValue=""><option value="">Choose driver</option>{(drivers.data ?? []).map(d=><option key={d.id} value={d.id}>{d.preferred_name ?? d.full_name}</option>)}</select></Field>
    <Field label="Maximum delivery stops *"><input type="number" name="stops" required min="1" max="1000" step="1"/></Field>
    <Field label="Vehicle / driver available again (MYT) *"><input type="datetime-local" name="end" required min={`${day}T10:01`}/></Field>
    </div><button className="primary" disabled={action.busy || vehicles.loading || drivers.loading || Boolean(vehicles.error || drivers.error)}>Create trip</button></form></details>
}

function CancelEmptyTrip({api, trip, onSaved}) {
  const action = useAction()
  if(trip.remaining_stops !== trip.max_stops || trip.status === 'DEPARTED') return null
  return <details><summary>Cancel empty trip</summary><form onSubmit={e=>{e.preventDefault(); const reason=new FormData(e.currentTarget).get('reason'); action.run(async()=>{await api.request(`/trips/${trip.id}/cancel`,{method:'POST',body:{reason}});onSaved()})}}><Feedback {...action}/><Field label="Cancellation reason"><input name="reason" required maxLength={1000}/></Field><button className="danger compact" disabled={action.busy}>Cancel trip</button></form></details>
}

export function DeliveryAvailability({api,user,onRequest}) {
  const [day,setDay]=useState(malaysiaDate()),[zone,setZone]=useState(''),[weight,setWeight]=useState(''),[vehicleType,setVehicleType]=useState('')
  const monday=weekStart(day)
  const query=useQuery(api,`/availability?${new URLSearchParams({date:monday,days:'7',zone,weight_kg:weight,vehicle_type:vehicleType})}`)
  const selected=query.data?.days.find(d=>d.date===day)
  const operational=isOperational(user.role)
  // Availability is advisory; allocation rechecks capacity in a transaction.
  useEffect(()=>{const timer=setInterval(query.reload,30000);return ()=>clearInterval(timer)},[query.reload])
  return <><PageHeading eyebrow="DELIVERY CAPACITY" title="Weekly delivery schedule" action={<Refresh onClick={query.reload} disabled={query.loading}/>}>Check the week and zone before requesting a delivery or discussing dates with your customer. Availability is not a booking or a delivery confirmation.</PageHeading>
    <div className="panel form-panel"><div className="form-grid"><Field label="Week containing"><input type="date" required value={day} onChange={e=>{if(e.target.value)setDay(e.target.value)}}/></Field><Field label="Delivery zone" hint="Select or enter the zone agreed with Logistics. Blank shows all zones."><input value={zone} onChange={e=>setZone(e.target.value)} maxLength={100} list="planned-zones" placeholder="All zones"/></Field><datalist id="planned-zones">{(query.data?.zones ?? []).map(z=><option value={z} key={z}/>)}</datalist>
    <Field label="Shipment weight (kg)" hint="Optional: check whether your load fits on one trip."><input type="number" min="0.01" max="99999999.99" step="0.01" value={weight} onChange={e=>setWeight(e.target.value)}/></Field><Field label="Required vehicle type" hint="Optional: match the type used in the request, e.g. VAN."><input value={vehicleType} maxLength={50} onChange={e=>setVehicleType(e.target.value)} placeholder="Any vehicle type"/></Field></div></div>
    {isManager(user.role) && <AvailabilitySettings api={api} onSaved={query.reload}/>}
    <div className="availability-legend" aria-label="Availability legend">{Object.keys(availabilityNames).map(code=><StatusBadge key={code} status={code}/>)}</div>
    <div className="week-toolbar"><button className="secondary compact" onClick={()=>setDay(shiftDate(day,-7))}>← Previous week</button><strong>{dateLabel(monday)} – {dateLabel(shiftDate(monday,6))}</strong><div className="inline-actions"><button className="secondary compact" onClick={()=>setDay(malaysiaDate())}>This week</button><button className="secondary compact" onClick={()=>setDay(shiftDate(day,7))}>Next week →</button></div></div>
    <QueryState query={query}>{query.data && <><p className="hint availability-updated">Updated {timeLabel(query.data.checked_at)} · Refreshes every 30 seconds. {zone ? `Zone: ${zone}.` : 'Showing all zones; choose the customer’s zone before promising a date.'}</p><section className="panel weekly-schedule" aria-label="Weekly departure availability"><div className="table-wrap"><table><caption className="sr-only">Weekly schedule, Monday to Sunday. Select a departure to inspect that day.</caption><thead><tr><th scope="col">Departure</th>{query.data.days.map(d=><th key={d.date} scope="col" aria-current={d.date===day?'date':undefined}>{new Intl.DateTimeFormat('en-MY',{weekday:'short',timeZone:'UTC'}).format(new Date(`${d.date}T00:00:00Z`))}<span className="cell-note">{dateLabel(d.date)}</span></th>)}</tr></thead><tbody>{['MORNING','AFTERNOON'].map((name,index)=><tr key={name}><th scope="row">{index===0?'10:00 AM':'3:00 PM'}</th>{query.data.days.map(d=>{const run=d.runs[index];return <td key={d.date} className={d.date===day?'selected-day':''}><button className="week-slot" aria-pressed={d.date===day} aria-label={`${dateLabel(d.date)}, ${index===0?'10:00 AM':'3:00 PM'}, ${availabilityNames[availabilityStatus(run.status)]}`} onClick={()=>setDay(d.date)}><StatusBadge status={run.status}/><small>{availabilityBookingCount(run)>0 ? `${availabilityBookingCount(run)} booking${availabilityBookingCount(run)===1?'':'s'}` : run.trips.length ? 'Capacity planned' : run.status==='DEPARTED' ? 'Departure has passed' : 'No confirmed schedule'}</small></button></td>})}</tr>)}</tbody></table></div></section>
      <div className="panel-heading"><div><h2>{dateLabel(day)} · Departure details</h2><p>Select any day in the weekly schedule above to inspect its trips.</p></div></div>
      {operational && <TripSetup key={day} api={api} day={day} onSaved={query.reload}/>}
      <div className="availability-grid">{(selected?.runs ?? []).map(run=><section className="panel" key={run.run}><div className="panel-heading"><div><h2>{run.run==='MORNING'?'10:00 AM':'3:00 PM'}</h2><p>{dateLabel(day)} · Malaysia time</p></div><StatusBadge status={run.status}/></div><div className="panel-padding"><p className="availability-explanation">{availabilityReason(run.status)}</p>
      {isRequester(user.role) && ['AVAILABLE','LIMITED'].includes(run.status) && <button className="primary request-departure" onClick={()=>onRequest({requested_date:day,preferred_run:run.run,delivery_zone:zone,shipment_weight_kg:weight,requested_vehicle_type:vehicleType})}>Request this departure <Icon name="arrow" size={16}/></button>}
      {!run.trips.length && !run.reservations?.length && <p>Logistics has not confirmed a schedule for this zone and departure.</p>}
      <details className="departure-details" open={operational}><summary>View schedule details</summary>
      {run.reservations?.map(booking=><article className="availability-trip" key={`booking-${booking.id}`}><strong>Whole-vehicle booking · {booking.zone ?? 'Zone not specified'}</strong><p>{booking.delivery_type==='PROJECT'?'Project / Event':'Normal delivery'} · {booking.vehicle_type ?? 'Vehicle not specified'}{operational && ` · ${booking.plate_number ?? 'Unassigned'} · ${booking.driver_name ?? 'Driver not assigned'} · DF-${String(booking.request_id).padStart(4,'0')}`}</p><p>{timeLabel(booking.scheduled_start)} – {timeLabel(booking.scheduled_end)}</p><p className="hint">The whole vehicle is reserved for this booking. Logistics must confirm whether another vehicle or shared trip is available.</p></article>)}
      {run.status==='FULL'  && <p className="hint">The planned trips are full. Logistics must confirm whether another vehicle or trip can be added.</p>}
      {run.trips.map(trip=><article className="availability-trip" key={trip.id}><div className="inline-actions"><strong>Trip {trip.id} · {trip.zone}</strong><StatusBadge status={trip.status}/></div><p>{trip.vehicle_type}{operational && ` · ${trip.plate_number} · ${trip.driver_name}`}</p><div className="capacity-values"><span><strong>{trip.remaining_kg} kg</strong> remaining of {trip.max_load_kg} kg</span><span><strong>{trip.remaining_stops} stops</strong> remaining of {trip.max_stops}</span></div><small>Reserved until {timeLabel(trip.scheduled_end)}</small>{operational && <CancelEmptyTrip api={api} trip={trip} onSaved={query.reload}/>}</article>)}
    </details></div></section>)}</div><div className="info-strip"><Icon name="info"/><p>Availability is preliminary. Logistics confirms the delivery after reviewing your request. Project / Event deliveries need a separate flexible schedule.</p></div></>}</QueryState>
  </>
}

export function SharedTripAssignment({api,request,reload,onConfirmed,batchId}) {
  const [batchDate,setBatchDate]=useState(request.requested_date),[batchRun,setBatchRun]=useState(request.preferred_run)

  const query=useQuery(api,`/availability?${new URLSearchParams({date:batchId?batchDate:request.requested_date,zone:request.delivery_zone ?? '',weight_kg:String(request.shipment_weight_kg),vehicle_type:request.requested_vehicle_type ?? ''})}`), action=useAction()
  const trips=(query.data?.runs.find(r=>r.run===(batchId?batchRun:request.preferred_run))?.trips ?? []).filter(t=>['AVAILABLE','LIMITED'].includes(t.status))
  return <form className="schedule-form" onSubmit={e=>{e.preventDefault();const tripId=new FormData(e.currentTarget).get('trip');action.run(async()=>{const result=await api.request(`/requests/${request.id}/trip-allocation`,{method:'POST',body:{trip_id:tripId,...(batchId?{batch_id:batchId}:{})}});onConfirmed?.(result);reload()})}}><h3>Assign to a shared trip</h3>{batchId&&<div className="form-grid"><Field label="Trip date"><input type="date" value={batchDate} onChange={e=>setBatchDate(e.target.value)}/></Field><Field label="Departure"><select value={batchRun} onChange={e=>setBatchRun(e.target.value)}><option value="MORNING">10:00 AM</option><option value="AFTERNOON">3:00 PM</option></select></Field></div>}<p className="hint">One stop and {request.shipment_weight_kg} kg will be reserved. Zone, departure, vehicle type and remaining capacity are checked again when saved.</p><Feedback {...action}/><Feedback error={query.error}/>{!request.delivery_zone ? <p className="alert error">This request has no zone. Use Correct request above to add it to the same request, or use Allocate resources for a whole vehicle.</p> : <><Field label="Matching trip"><select name="trip" required defaultValue=""><option value="">{query.loading?'Loading trips…':'Choose a trip'}</option>{trips.map(t=><option key={t.id} value={t.id}>Trip {t.id} · {t.zone} · {t.plate_number} · {t.remaining_kg} kg / {t.remaining_stops} stops left</option>)}</select></Field>{!query.loading && !trips.length && <p className="hint">No matching available trip. Create one in Delivery availability, or use an exclusive schedule.</p>}<div className="form-footer"><button className="primary" disabled={action.busy || query.loading || !trips.length}>Assign to trip</button><Refresh onClick={query.reload} disabled={query.loading}/></div></>}</form>
}
