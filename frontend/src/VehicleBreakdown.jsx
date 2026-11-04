import {useState} from 'react'
import {Feedback, Field} from './components'
import {useAction} from './hooks'
import {timeLabel} from './model'

export function AffectedBookings({rows, showRequest = false}) {
  return <ul>{rows.map(row => <li key={row.schedule_id}>
    {showRequest && `DF-${String(row.request_id).padStart(4, '0')} · `}
    {row.do_number || (row.batch_number ? `Batch ${row.batch_number}` : `Booking #${row.schedule_id}`)} · {timeLabel(row.scheduled_start)} MYT
  </li>)}</ul>
}

export default function VehicleBreakdown({api, vehicle, onClose}) {
  const action = useAction()
  const [result, setResult] = useState(null)
  function submit(event) {
    event.preventDefault()
    const reason = new FormData(event.currentTarget).get('reason').trim()
    action.run(async () => {
      const saved = await api.request(`/config/vehicles/${vehicle.id}/breakdowns`, {method:'POST', body:{reason}})
      setResult(saved)
    })
  }
  return <section className="panel form-panel">
    <h2>Report breakdown · {vehicle.plate_number}</h2>
    <Feedback {...action}/>
    {result ? <>
      <p>Breakdown recorded. {result.affected_schedules.length} affected bookings across {result.affected_requests} requests.</p>
      {!!result.affected_requests && <>
        <p>Requesters have been notified. Use Planning to review each affected booking.</p>
        <AffectedBookings rows={result.affected_schedules} showRequest/>
      </>}
      <button type="button" className="secondary" onClick={onClose}>Close</button>
    </> : <form onSubmit={submit}>
      <p className="hint">This sends an in-app alert to the requester for each affected request. Review vehicle assignment and rescheduling separately in Planning.</p>
      <Field label="Breakdown details *"><textarea name="reason" required maxLength={1000} rows={3}/></Field>
      <div className="allocation-actions">
        <button type="button" className="secondary" onClick={onClose} disabled={action.busy}>Cancel</button>
        <button className="primary" disabled={action.busy}>{action.busy ? 'Reporting…' : 'Report and notify'}</button>
      </div>
    </form>}
  </section>
}
