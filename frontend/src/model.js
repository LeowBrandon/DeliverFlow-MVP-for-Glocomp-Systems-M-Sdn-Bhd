export const roleNames = {SALES: 'Sales', PROCUREMENT: 'Procurement', PRODUCT: 'Product', LOGISTICS: 'Logistics', MANAGEMENT: 'Management', ADMIN: 'Admin', DRIVER: 'Driver'}
export function purchaseOrders(order) {
  return Array.isArray(order?.po_numbers)?order.po_numbers:order?.po_number?[order.po_number]:[]
}
export const purchaseOrderText=order=>purchaseOrders(order).join(', ')||'Not provided'
export const isRequester = role => ['SALES', 'PROCUREMENT', 'PRODUCT'].includes(role)
export const isOperational = role => ['LOGISTICS', 'MANAGEMENT', 'ADMIN'].includes(role)
export const canReviewPriority = role => ['LOGISTICS','MANAGEMENT'].includes(role)
export const canPublishDepartureStatus = role => ['LOGISTICS','MANAGEMENT'].includes(role)
export const canManageResources = role => ['LOGISTICS', 'MANAGEMENT', 'ADMIN'].includes(role)
export const isManager = role => ['MANAGEMENT', 'ADMIN'].includes(role)
export const userAccessSnapshot = user => Object.fromEntries(['full_name','email','role','is_active','phone_number'].map(key=>[key,user[key] ?? null]))
export function filterUsers(users,{search='',role='',status=''}) {
  const term=search.trim().toLowerCase()
  return users.filter(user=>(!term || [user.full_name,user.email,user.phone_number].some(value=>String(value ?? '').toLowerCase().includes(term))) && (!role || user.role===role) && (!status || user.is_active===(status==='ACTIVE')))
}
export const availabilityNames = {AVAILABLE:'Available',LIMITED:'Limited',FULL:'Full',UNAVAILABLE:'Unavailable',NOT_PLANNED:'Not planned yet'}
export function availabilityStatus(status) {
  return Object.hasOwn(availabilityNames,status) ? status : 'UNAVAILABLE'
}
export function availabilityLabel(status) {
  return {RESERVED:'Vehicle fully reserved',NO_FIT:'Load does not fit',DEPARTED:'Departure closed',CHECK_LOGISTICS:'Check with Logistics',NEEDS_REVIEW:'Needs review'}[status] ?? availabilityNames[availabilityStatus(status)]
}
export function availabilityReason(status) {
  return {AVAILABLE:'Logistics / Management has reviewed this zone and departure and published it as open for more delivery requests. Each request still needs approval and allocation.',LIMITED:'Some availability may remain. Check with Logistics before promising a date.',FULL:'Logistics / Management has marked this zone and departure as unable to accept more deliveries under the current plan.',NOT_PLANNED:'Logistics / Management has not confirmed availability for this zone and departure. This does not mean capacity is available.',UNAVAILABLE:'Logistics / Management has marked this zone and departure as not offering delivery.',NEEDS_REVIEW:'Resources, bookings or zone configuration changed after publication. Ask Logistics to review and publish the status again.',RESERVED:'A whole vehicle is reserved for this interval. Capacity for an additional delivery or another vehicle must be confirmed by Logistics.',NO_FIT:'The entered shipment does not fit the remaining load on any matching trip. Ask Logistics about splitting delivery or another trip.',DEPARTED:'This departure time has passed.',CHECK_LOGISTICS:'Logistics must resolve a vehicle or driver availability issue.'}[status] ?? 'Capacity is not confirmed. Check with Logistics.'
}
export function availabilityBookingCount(run) {
  return (run.reservations?.length ?? 0)+(run.trips ?? []).reduce((n,t)=>n+Math.max(0,t.max_stops-t.remaining_stops),0)
}
export const money = value => value == null ? 'Not calculated' : new Intl.NumberFormat('en-MY', {style: 'currency', currency: 'MYR'}).format(Number(value))
export const label = value => String(value ?? '—').replaceAll('_', ' ').toLowerCase().replace(/\b\w/g, s => s.toUpperCase())
export function malaysiaDate(value = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {timeZone: 'Asia/Kuala_Lumpur', year: 'numeric', month: '2-digit', day: '2-digit'}).formatToParts(new Date(value))
  const find = type => parts.find(p => p.type === type).value
  return `${find('year')}-${find('month')}-${find('day')}`
}
export function dateLabel(value) {
  if (!value) return '—'
  return new Intl.DateTimeFormat('en-MY', {dateStyle: 'medium', timeZone: 'Asia/Kuala_Lumpur'}).format(new Date(value.length === 10 ? `${value}T00:00:00+08:00` : value))
}
// Calendar-only arithmetic avoids local timezone shifts around midnight and year boundaries.
export function shiftDate(day, offset) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + offset * 86400000).toISOString().slice(0, 10)
}
export function weekStart(day) {
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay()
  return shiftDate(day, -((weekday + 6) % 7))
}
export function timeLabel(value) {
  if (!value) return '—'
  return new Intl.DateTimeFormat('en-MY', {dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kuala_Lumpur'}).format(new Date(value))
}
export function timestamp(value) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) throw new Error('Choose a valid date and time.')
  return `${value}:00+08:00`
}
export function deliveryPayload(form, type) {
  const result = {delivery_type: type}
  for (const name of ['so_number','po_number','customer_name', 'delivery_address', 'requested_date', 'requirements', 'shipment_size', 'delivery_zone', 'requested_vehicle_type', 'customer_contact_name', 'customer_contact_phone','destination_region','destination_country','delivery_locality','transport_service_code']) {
    const value = String(form.get(name) ?? '').trim()
    if (value) result[name] = value
  }
  if(form.has('po_numbers')) {
    delete result.po_number
    const seen=new Set()
    result.po_numbers=form.getAll('po_numbers').map(value=>String(value).trim()).filter(value=>{
      if(!value||seen.has(value.toLowerCase()))return false
      seen.add(value.toLowerCase());return true
    })
  }
  result.shipment_weight_kg = Number(form.get('shipment_weight_kg'))
  if (type === 'NORMAL') result.preferred_run = form.get('preferred_run')
  else result.project_details={site_name:String(form.get('project_site_name')??'').trim(),access_start:timestamp(String(form.get('project_access_start')??'')),access_end:timestamp(String(form.get('project_access_end')??'')),requested_manpower:form.get('requested_manpower')==null||form.get('requested_manpower')===''?null:Number(form.get('requested_manpower')),requested_equipment:String(form.get('requested_equipment')??'').trim()||null}
  return result
}
export function packagingPayload(rows) {
  return rows.map(row=>Object.fromEntries(Object.entries(row).filter(([,value])=>value!=='' && value!=null).map(([key,value])=>[key,key==='unit'?value:Number(value)])))
}
export function packageGrossWeight(rows) {
  return rows.reduce((total,p)=>total+Number(p.quantity)*Math.round(Number(p.gross_weight_kg)*100),0)/100
}
export const conditionFields = {
  delivery_type: ['Delivery type', 'string'], estimated_cost_rm: ['Calculated cost (RM)', 'number'], shipment_weight_kg: ['Shipment weight (kg)', 'number'],
  shipment_size: ['Shipment size', 'string'], priority: ['Priority', 'string'], urgency: ['Urgency', 'string'], delivery_zone: ['Delivery zone', 'string'],
  requested_vehicle_type: ['Vehicle type', 'string'], preferred_run: ['Preferred run', 'string'], requested_date: ['Requested date', 'string'],
  customer_contact_name: ['Contact name', 'string'], customer_contact_phone: ['Contact phone', 'string'], requirements: ['Requirements', 'string'], requester_role: ['Requester role', 'string'],destination_region:['Destination region','string'],destination_country:['Destination country','string'],transport_service_code:['Transport option code','string'],
}
export const operatorNames = {eq: 'Equals', ne: 'Does not equal', gt: 'Greater than', gte: 'At least', lt: 'Less than', lte: 'At most', in: 'Is one of', not_in: 'Is not one of', exists: 'Has a value'}
export function conditionDraft(conditions = {}) {
  const all = [...(conditions.all ?? [])]
  if (conditions.delivery_type) all.push({field: 'delivery_type', op: 'eq', value: conditions.delivery_type})
  if (conditions.cost_gte !== undefined) all.push({field: 'estimated_cost_rm', op: 'gte', value: conditions.cost_gte})
  if (conditions.cost_lt !== undefined) all.push({field: 'estimated_cost_rm', op: 'lt', value: conditions.cost_lt})
  const draft = rows => rows.map(r => ({...r, value: Array.isArray(r.value) ? r.value.join('\n') : String(r.value)}))
  return {all: draft(all), any: draft(conditions.any ?? [])}
}
export function buildConditions(draft) {
  const result = {}
  for (const group of ['all', 'any']) {
    if (!draft[group].length) continue
    result[group] = draft[group].map(({field, op, value}) => {
      const numeric = conditionFields[field]?.[1] === 'number'
      const scalar = raw => {
        if (!String(raw).trim()) throw new Error('Every condition needs a value.')
        const parsed = numeric ? Number(raw) : String(raw).trim()
        if (numeric && !Number.isFinite(parsed)) throw new Error('Numeric conditions need a valid number.')
        return parsed
      }
      return {field, op, value: op === 'exists' ? value === 'true' : ['in', 'not_in'].includes(op) ? String(value).split(/\r?\n/).map(scalar) : scalar(value)}
    })
  }
  return result
}
export function filterRequests(rows, {search = '', status = '', type = '', date = ''}) {
  const term = search.trim().toLowerCase()
  return rows.filter(r => (!term || `${r.id} DF-${String(r.id).padStart(4,'0')} ${r.customer_name} ${r.so_number ?? ''} ${purchaseOrders(r).join(' ')} ${r.delivery_address ?? ''} ${r.delivery_zone ?? ''} ${(r.batches ?? []).map(b=>b.do_number).join(' ')}`.toLowerCase().includes(term)) && (!status || r.status === status) && (!type || r.delivery_type === type) && (!date || r.requested_date === date))
}
// Only explicit state mappings are suggestions; unassigned workbook rows stay in configuration.
export function localitySuggestions(rows=[],region='') {
  return region ? (rows ?? []).filter(row=>row.destination_region===region) : []
}
export const statusTitles={
  REQUEST_APPROVED:'Request approved',REQUEST_REJECTED:'Request rejected',
  COST_APPROVED:'Cost approved',COST_REJECTED:'Cost rejected',DELIVERY_FAILED:'Delivery attempt failed',
  DELIVERY_OVERDUE:'Delivery Follow-up Required',
}
