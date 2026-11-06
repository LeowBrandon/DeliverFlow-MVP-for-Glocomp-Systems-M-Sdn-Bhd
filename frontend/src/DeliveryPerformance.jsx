import {useState} from 'react'

function DetailTable({title, headers, rows}) {
  const [page, setPage] = useState(0)
  const pageSize = 20
  return <details>
    <summary>{title} ({rows.length})</summary>
    {rows.length ? <>
      <div className="table-wrap"><table>
        <thead><tr>{headers.map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
        <tbody>{rows.slice(page * pageSize, (page + 1) * pageSize).map(({id, cells}) =>
          <tr key={id}>{cells.map((value, index) => <td key={headers[index]}>{value ?? '—'}</td>)}</tr>
        )}</tbody>
      </table></div>
      {rows.length > pageSize && <div className="allocation-actions">
        <button className="secondary compact" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
        <span>Page {page + 1} of {Math.ceil(rows.length / pageSize)}</span>
        <button className="secondary compact" disabled={(page + 1) * pageSize >= rows.length} onClick={() => setPage(page + 1)}>Next</button>
      </div>}
    </> : <p className="hint">No matching records.</p>}
  </details>
}

const deliveryHeaders = ['Request', 'DO', 'Batch', 'Customer', 'State / region']
function deliveryRows(rows, dateKey) {
  return rows.map(row => ({
    id: row.schedule_id ?? `${row.request_id}:${row.batch_number}`,
    cells: [`DF-${row.request_id.padStart(4, '0')}`, row.do_number, row.batch_number, row.customer_name, row.destination_region,
      ...(dateKey ? [row[dateKey]] : [])],
  }))
}

export default function DeliveryPerformance({data}) {
  const {pod} = data
  return <>
    <section className="panel form-panel">
      <h2>Delivery performance</h2>
      <p className="hint">{data.basis}</p>
      <div className="stat-grid">
        <div className="stat-card"><span>Past scheduled end — completion pending confirmation</span><strong>{data.overdue.length}</strong></div>
        <div className="stat-card"><span>Awaiting scheduling</span><strong>{data.unscheduled.length}</strong></div>
        <div className="stat-card"><span>POD coverage</span><strong>{pod.rate == null ? '—' : `${pod.rate}%`}</strong><small>{pod.with_pod} of {pod.completed} completed deliveries</small></div>
      </div>
      <p className="hint">Approved, open deliveries past their scheduled end time. Goods may already have arrived while POD is pending; this is a follow-up list, not proof of late delivery.</p>
      <DetailTable title="Past scheduled end — completion pending confirmation" headers={[...deliveryHeaders, 'Scheduled end (MYT)']} rows={deliveryRows(data.overdue, 'scheduled_end_myt')}/>
      <DetailTable title="Awaiting scheduling" headers={[...deliveryHeaders, 'Requested date']} rows={deliveryRows(data.unscheduled, 'requested_date')}/>
      <DetailTable title="Completed deliveries missing POD" headers={deliveryHeaders} rows={deliveryRows(pod.missing)}/>
    </section>
    <section className="panel form-panel">
      <h2>Resource usage</h2>
      <p className="hint">{data.resource_basis}</p>
      <p>Outsourced due to vehicle shortage <strong>{data.vehicle_shortages}</strong> · Driver shortage <strong>{data.driver_shortages}</strong></p>
      {[['Vehicles', data.vehicles], ['Drivers', data.drivers]].map(([label, rows]) =>
        <DetailTable key={label} title={label} headers={[label, 'Scheduled trips', 'Completed trips']}
          rows={rows.map(row => ({id: row.id, cells: [row.name, row.scheduled, row.completed]}))}/>)}
    </section>
  </>
}
