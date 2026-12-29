import { check } from './errors.js';

export function id(value) {
  check(typeof value === 'string' && /^[1-9]\d{0,17}$/.test(value), 400, 'Invalid ID');
  return value;
}
export function scalarId(value) {
  check((typeof value === 'string' || (typeof value === 'number' && Number.isSafeInteger(value))) && /^[1-9]\d{0,17}$/.test(String(value)), 400, 'Invalid ID');
  return String(value);
}
export function bodyObject(body, allowed) {
  check(body && typeof body === 'object' && !Array.isArray(body), 400, 'JSON object required');
  check(Object.keys(body).every(k => allowed.includes(k)), 400, 'Unknown or server-controlled property');
}
export function text(value, name, max, required = true) {
  if (!required && (value === undefined || value === null)) return null;
  check(typeof value === 'string' && value.trim().length > 0 && value.length <= max, 400, `${name} must contain 1-${max} characters`);
  return value.trim();
}
export function number(value, name, min, max, decimals = 2) {
  check(typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max && Math.abs(value * 10 ** decimals - Math.round(value * 10 ** decimals)) < 0.00001, 400, `Invalid ${name}`);
  return value;
}
export function driverPhone(value) {
  const raw = text(value, 'phone_number', 30);
  check(/^[+\d ()-]+$/.test(raw), 400, 'Enter a phone number with country code, or a Malaysian local number');
  let phone = raw.replace(/[ ()-]/g, '');
  if (/^0[1-9]\d{7,9}$/.test(phone)) phone = `+60${phone.slice(1)}`;
  check(/^\+[1-9]\d{7,14}$/.test(phone), 400, 'Enter a valid international phone number, e.g. +60123456789');
  return phone;
}
export function date(value) {
  check(typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value), 400, 'requested_date must be YYYY-MM-DD');
  const parsed = new Date(`${value}T00:00:00Z`);
  check(Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === value, 400, 'Invalid requested_date');
  return value;
}
export function purchaseOrderInput(body) {
  check(!(Object.hasOwn(body,'po_numbers')&&Object.hasOwn(body,'po_number')),400,'Use po_numbers or the legacy po_number field, not both');
  const values=Object.hasOwn(body,'po_numbers')?body.po_numbers:body.po_number==null||body.po_number===''?[]:[body.po_number];
  check(Array.isArray(values)&&values.length<=50,400,'Glocomp purchase orders must be a list of up to 50 numbers');
  const seen=new Set(),orders=[];
  for(const value of values) {
    const po=text(value,'Glocomp Purchase Order No.',100),key=po.toLowerCase();
    if(!seen.has(key)){seen.add(key);orders.push(po);}
  }
  return {po_numbers:orders,po_number:orders[0]??null};
}
export function requestInput(body) {
  const allowed = ['so_number','po_number','po_numbers','customer_name', 'delivery_address', 'delivery_type', 'requested_date', 'preferred_run', 'requirements', 'shipment_size', 'shipment_weight_kg', 'delivery_zone', 'requested_vehicle_type', 'customer_contact_name', 'customer_contact_phone','destination_region','destination_country','delivery_locality','transport_service_code','project_details'];
  bodyObject(body, allowed);
  const r = {
    so_number: text(body.so_number,'SO Number',100),
    ...purchaseOrderInput(body),
    customer_name: text(body.customer_name, 'customer_name', 200),
    customer_contact_phone: text(body.customer_contact_phone, 'Contact phone', 30),
    delivery_address: text(body.delivery_address, 'delivery_address', 2000),
    delivery_type: body.delivery_type,
    requested_date: date(body.requested_date),
    preferred_run: body.preferred_run ?? null,
    shipment_weight_kg: number(body.shipment_weight_kg, 'shipment_weight_kg', 0.01, 99999999.99),
    shipment_size: body.shipment_size ?? null,
    priority: 'NORMAL', urgency: 'NORMAL'
  };
  check(['NORMAL', 'PROJECT'].includes(r.delivery_type), 400, 'delivery_type must be NORMAL or PROJECT (including events)');
  check(r.preferred_run === null || ['MORNING', 'AFTERNOON'].includes(r.preferred_run), 400, 'Invalid preferred_run');
  check(r.delivery_type !== 'NORMAL' || r.preferred_run !== null, 400, 'Normal delivery needs preferred_run');
  check(r.shipment_size === null || ['SMALL', 'MEDIUM', 'LARGE'].includes(r.shipment_size), 400, 'Invalid shipment_size');
  check(['LOW', 'NORMAL', 'HIGH'].includes(r.priority) && ['NORMAL', 'URGENT'].includes(r.urgency), 400, 'Invalid priority or urgency');
  for (const [key, max] of Object.entries({requirements: 5000, delivery_zone: 100, requested_vehicle_type: 50, customer_contact_name: 150})) r[key] = text(body[key], key, max, false);
  for(const key of ['destination_region','destination_country','delivery_locality']) r[key]=text(body[key],key,100,false);
  r.transport_service_code=text(body.transport_service_code,'transport_service_code',60,false);
  if(r.delivery_type==='PROJECT'){r.customer_contact_name=text(body.customer_contact_name,'Site PIC name',150);r.project_details=projectDetailsInput(body.project_details);}
  else {check(body.project_details==null,400,'Project site details are only for Project / Event requests');r.project_details=null;}
  return r;
}

export function projectDetailsInput(value) {
  bodyObject(value,['site_name','access_start','access_end','requested_manpower','requested_equipment']);
  const timestamp=(value,name)=>{
    check(typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)&&Number.isFinite(+new Date(value)),400,`${name} requires a valid date/time with timezone`);
    date(value.slice(0,10));return new Date(value).toISOString();
  };
  const input={site_name:text(value.site_name,'Event / site name',200),access_start:timestamp(value.access_start,'Access window start'),access_end:timestamp(value.access_end,'Access window end'),
    requested_manpower:value.requested_manpower==null?null:number(value.requested_manpower,'Requested manpower',0,9999,0),
    requested_equipment:value.requested_equipment==null||value.requested_equipment===''?null:text(value.requested_equipment,'Requested equipment',1000)};
  check(new Date(input.access_end)>new Date(input.access_start),400,'Access window end must be after its start');
  return input;
}

export function packageInput(value=[]) {
  check(Array.isArray(value) && value.length<=50,400,'Provide at most 50 package rows');
  return value.map(p=>{
    bodyObject(p,['unit','quantity','length_cm','width_cm','height_cm','gross_weight_kg','net_weight_kg']);
    check(['BX','PL','CTN'].includes(p.unit),400,'Package unit must be BX, PL or CTN');
    const row={unit:p.unit,quantity:number(p.quantity,'Package quantity',1,1000000,0),gross_weight_kg:number(p.gross_weight_kg,'Package gross weight',0.01,99999999.99)};
    const dimensions=['length_cm','width_cm','height_cm'];
    const count=dimensions.filter(k=>p[k]!=null).length;
    check(count===0 || count===3,400,'Provide all three package dimensions');
    for(const key of dimensions) if(p[key]!=null) row[key]=number(p[key],key,0.01,999999.99);
    if(p.net_weight_kg!=null) row.net_weight_kg=number(p.net_weight_kg,'Package net weight',0,row.gross_weight_kg);
    return row;
  });
}

export function scheduleInput(body, request) {
  bodyObject(body, ['vehicle_id', 'driver_id', 'scheduled_start', 'scheduled_end']);
  const vehicle = scalarId(body.vehicle_id);
  const driver = body.driver_id == null ? null : scalarId(body.driver_id);
  for (const key of ['scheduled_start', 'scheduled_end']) check(typeof body[key] === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(body[key]), 400, `${key} needs an ISO timestamp with timezone`);
  date(body.scheduled_start.slice(0, 10));
  date(body.scheduled_end.slice(0, 10));
  const start = new Date(body.scheduled_start), end = new Date(body.scheduled_end);
  check(Number.isFinite(+start) && Number.isFinite(+end) && end > start, 400, 'Invalid schedule interval');
  const local = new Date(+start + 8 * 3600000).toISOString();
  check(local.slice(0, 10) === request.requested_date, 422, 'Schedule must start on requested_date in Malaysia');
  if (request.delivery_type === 'NORMAL') {
    const expected = request.preferred_run === 'MORNING' ? '10:00:00.000' : '15:00:00.000';
    check(local.slice(11, 23) === expected, 422, 'Normal departures are 10:00 or 15:00 Malaysia time for the selected run');
  }
  return {vehicle, driver, start, end};
}
