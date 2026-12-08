import {useState} from 'react'
import {Feedback} from './components'
import {useAction} from './hooks'

const days = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

export function WorkingHoursSummary({hours}) {
  if (hours == null) return <small>Working hours not set</small>
  if (!hours.length) return <small>No working days configured</small>
  return <details>
    <summary>Working hours (MYT)</summary>
    <ul>{hours.map(row => <li key={row.day}>{days[row.day - 1]} · {row.start}–{row.end}</li>)}</ul>
  </details>
}

export default function DriverWorkingHours({api, driver, onClose, onSaved}) {
  const action = useAction()
  const original = driver.driver_working_hours ?? null
  const [enabled, setEnabled] = useState(() => new Set(original?.map(row => row.day)))
  function toggle(day, checked) {
    setEnabled(current => {
      const next = new Set(current)
      if (checked) next.add(day)
      else next.delete(day)
      return next
    })
  }
  function save(hours) {
    action.run(async () => {
      await api.request(`/config/drivers/${driver.id}/working-hours`, {
        method: 'PUT', body: {working_hours: hours, expected_working_hours: original},
      })
      onSaved(`Working hours updated for ${driver.full_name}.`)
    })
  }
  function submit(event) {
    event.preventDefault()
    const values = new FormData(event.currentTarget)
    save([...enabled].map(day => ({day, start: values.get(`start-${day}`), end: values.get(`end-${day}`)})))
  }
  return <form className="panel form-panel" onSubmit={submit}>
    <h2>Working hours · {driver.full_name}</h2>
    <p className="hint">Choose one work period per day in Malaysia time. Leave a day unchecked for a day off. Use this weekly schedule as a reference when planning deliveries.</p>
    <Feedback {...action}/>
    <div className="table-wrap"><table>
      <thead><tr><th scope="col">Workday</th><th scope="col">Start (MYT)</th><th scope="col">End (MYT)</th></tr></thead>
      <tbody>{days.map((name, index) => {
        const day = index + 1
        const shift = original?.find(row => row.day === day)
        const active = enabled.has(day)
        return <tr key={day}>
          <th scope="row"><label><input type="checkbox" checked={active} disabled={action.busy} onChange={event => toggle(day, event.target.checked)}/> {name}</label></th>
          <td><input type="time" name={`start-${day}`} aria-label={`${name} start`} required={active} disabled={!active || action.busy} defaultValue={shift?.start}/></td>
          <td><input type="time" name={`end-${day}`} aria-label={`${name} end`} required={active} disabled={!active || action.busy} defaultValue={shift?.end}/></td>
        </tr>
      })}</tbody>
    </table></div>
    <div className="allocation-actions">
      <button type="button" className="secondary" disabled={action.busy} onClick={onClose}>Cancel</button>
      {original !== null && <button type="button" className="secondary" disabled={action.busy} onClick={() => save(null)}>Clear working hours</button>}
      <button className="primary" disabled={action.busy}>{action.busy ? 'Saving…' : 'Save working hours'}</button>
    </div>
  </form>
}
