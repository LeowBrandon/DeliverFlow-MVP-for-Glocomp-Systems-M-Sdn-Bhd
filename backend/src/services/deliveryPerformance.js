import {percent} from './outsourcingReport.js';

function resourceCounts(rows, idField, nameField) {
  const resources = new Map();
  for (const row of rows) {
    if (row[idField] == null) continue;
    const resource = resources.get(row[idField]) ?? {id: row[idField], name: row[nameField], trips: new Map()};
    const key = row.trip_id ? `trip:${row.trip_id}` : `schedule:${row.schedule_id}`;
    const completed = row.trip_id ? row.trip_completed : row.status === 'COMPLETED';
    resource.trips.set(key, completed || resource.trips.get(key) === true);
    resources.set(resource.id, resource);
  }
  return [...resources.values()].map(({id, name, trips}) => ({
    id, name, scheduled: trips.size, completed: [...trips.values()].filter(Boolean).length,
  })).sort((a,b) => b.scheduled-a.scheduled || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

export function deliveryPerformance(rows, unscheduled) {
  const scheduleRows = rows.map(({past_end, ...row}) => ({
    ...row,
    overdue: row.request_status === 'APPROVED' && ['PLANNED','IN_PROGRESS'].includes(row.status) && past_end,
  }));
  const eligible = scheduleRows.filter(row => row.request_status === 'APPROVED' && row.status !== 'CANCELLED');
  const completed = eligible.filter(row => row.status === 'COMPLETED');
  const missingPod = completed.filter(row => !row.has_successful_pod);
  const withPod = completed.length-missingPod.length;
  const internal = eligible.filter(row => row.transport_mode === 'INTERNAL');
  const outsourced = eligible.filter(row => row.transport_mode === 'OUTSOURCED');
  return {
    scheduleRows,
    performance: {
      overdue: eligible.filter(row => row.overdue),
      unscheduled,
      pod: {completed: completed.length, with_pod: withPod, rate: percent(withPod, completed.length), missing: missingPod},
      vehicles: resourceCounts(internal, 'vehicle_id', 'plate_number'),
      drivers: resourceCounts(internal, 'driver_id', 'driver_name'),
      vehicle_shortages: outsourced.filter(row => row.reason_category === 'VEHICLE_UNAVAILABLE').length,
      driver_shortages: outsourced.filter(row => row.reason_category === 'DRIVER_UNAVAILABLE').length,
      basis: 'Scheduled deliveries use scheduled start dates. Approved deliveries awaiting scheduling use requested dates. Dates are inclusive in Malaysia time.',
      resource_basis: 'Internal fleet only. Shared trips count once per resource and are complete when at least one delivery completed and no approved stops remain open. Cancelled attempts are excluded.',
    },
  };
}
