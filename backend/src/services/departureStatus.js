import {createHash} from 'node:crypto';
import {check} from '../errors.js';
import {bodyObject,date,number,text} from '../validation.js';
import {transaction,CONFIG_LOCK} from './deliveries.js';
import {SCHEDULING_LOCK} from './trips.js';
import {audit} from './configuration.js';

export const zoneKey=value=>String(value??'').trim().toLowerCase();
export const departureTime=(day,run)=>`${day}T${run==='MORNING'?'10':'15'}:00:00+08:00`;

// Fingerprints use unfiltered plan inputs, not Sales' optional weight/type filters.
// All zones share a fleet: changing its availability can affect any departure.
export async function planSignatures(db,dates) {
  const start=`${dates[0]}T00:00:00+08:00`,end=new Date(Date.parse(`${dates.at(-1)}T00:00:00+08:00`)+86400000).toISOString();
  const fleet=(await db.query(`SELECT id,vehicle_type,max_load_kg,capacity_confirmed,is_active FROM vehicles ORDER BY id`)).rows;
  const drivers=(await db.query(`SELECT id,role,is_active FROM app_users WHERE role='DRIVER'
    OR id IN (SELECT driver_id FROM delivery_schedules WHERE status<>'CANCELLED')
    OR id IN (SELECT driver_id FROM delivery_trips WHERE status='OPEN') ORDER BY id`)).rows;
  const regions=(await db.query('SELECT name,delivery_zone,is_active FROM delivery_regions ORDER BY name')).rows;
  const trips=(await db.query(`SELECT id,vehicle_id,driver_id,delivery_zone,scheduled_start,scheduled_end,max_stops FROM delivery_trips
    WHERE status='OPEN' AND scheduled_start<$2 AND scheduled_end>$1 ORDER BY id`,[start,end])).rows;
  const schedules=(await db.query(`SELECT s.id,s.vehicle_id,s.driver_id,s.trip_id,s.transport_mode,s.status,s.scheduled_start,s.scheduled_end,
    r.delivery_zone,r.requested_vehicle_type,coalesce(b.weight_kg,r.shipment_weight_kg) AS weight_kg
    FROM delivery_schedules s JOIN delivery_requests r ON r.id=s.delivery_request_id LEFT JOIN delivery_batches b ON b.id=s.batch_id
    WHERE s.status<>'CANCELLED' AND s.scheduled_start<$2 AND s.scheduled_end>$1 ORDER BY s.id`,[start,end])).rows;
  const result=new Map();
  for(const day of dates)for(const run of ['MORNING','AFTERNOON']) {
    // Review the whole operating date, not only the departure instant: a 10:30
    // booking can affect a 10:00 delivery's return journey and later allocation.
    const from=Date.parse(`${day}T00:00:00+08:00`),until=from+86400000;
    const overlaps=r=>+r.scheduled_start<until&&+r.scheduled_end>from;
    result.set(`${day}/${run}`,createHash('sha256').update(JSON.stringify({fleet,drivers,regions,trips:trips.filter(overlaps),schedules:schedules.filter(overlaps)})).digest('hex'));
  }
  return result;
}

export function publishedStatus(publication,signature,departure,now=Date.now()) {
  const needsReview=Boolean(publication&&publication.plan_signature!==signature);
  return {status:+new Date(departure)<=now?'DEPARTED':needsReview?'NEEDS_REVIEW':publication?.status??'NOT_PLANNED',
    needs_review:needsReview,published_status:publication?.status??null,note:publication?.note??null,
    published_at:publication?.published_at??null,version:publication?.version??0};
}

export async function applyPublishedStatuses(db,calendar,zone,operational,plannedZones) {
  const dates=calendar.map(day=>day.date),signatures=await planSignatures(db,dates);
  const publications=(await db.query(`SELECT *,to_char(departure_date,'YYYY-MM-DD') AS day FROM departure_status_publications
    WHERE departure_date BETWEEN $1 AND $2 ORDER BY delivery_zone`,[dates[0],dates.at(-1)])).rows;
  const configured=(await db.query('SELECT DISTINCT delivery_zone FROM delivery_regions WHERE is_active=TRUE ORDER BY delivery_zone')).rows;
  const names=new Map([...configured.map(r=>r.delivery_zone),...plannedZones,...publications.map(r=>r.delivery_zone)].map(name=>[zoneKey(name),name]));
  const zones=[...names.values()].sort();
  const lookup=new Map(publications.map(p=>[`${p.day}/${p.departure_run}/${p.zone_key}`,p]));
  for(const day of calendar)for(const run of day.runs) {
    const key=`${day.date}/${run.run}`,signature=signatures.get(key);
    run.capacity_status=run.status;
    run.zone_statuses=(zone?[names.get(zoneKey(zone))??zone]:zones).map(name=>({zone:name,
      ...publishedStatus(lookup.get(`${key}/${zoneKey(name)}`),signature,run.departure)}));
    const selected=zone?run.zone_statuses[0]:null;
    Object.assign(run,selected??{status:+run.departure<=Date.now()?'DEPARTED':'NOT_PLANNED',needs_review:false,version:0});
    if(operational)run.plan_signature=signature;
  }
  return {zones,publishable_zones:configured.map(r=>r.delivery_zone)};
}

function slotInput(body) {
  const day=date(body.date),zone=text(body.delivery_zone,'Delivery zone',100);
  check(['MORNING','AFTERNOON'].includes(body.run),400,'Choose MORNING or AFTERNOON');
  return {day,zone,run:body.run};
}

export async function publishDepartureStatus(pool,actor,body) {
  check(['LOGISTICS','MANAGEMENT'].includes(actor.role),403,'Only Logistics and Management can publish departure status');
  bodyObject(body,['date','run','delivery_zone','status','note','expected_version','plan_signature']);
  const {day,zone,run}=slotInput(body),version=number(body.expected_version,'Status version',0,2147483646,0);
  check(['AVAILABLE','LIMITED','FULL','UNAVAILABLE','NOT_PLANNED'].includes(body.status),400,'Choose a valid departure status');
  const note=text(body.note,'Status note',1000);
  check(typeof body.plan_signature==='string'&&/^[a-f0-9]{64}$/.test(body.plan_signature),400,'Reload the schedule before publishing');
  return transaction(pool,async db=>{
    // Keep the same lock ordering as resource changes and configuration.
    await db.query('SELECT pg_advisory_xact_lock($1)',[CONFIG_LOCK]);
    await db.query('SELECT pg_advisory_xact_lock($1)',[SCHEDULING_LOCK]);
    const canonical=(await db.query(`SELECT delivery_zone FROM delivery_regions WHERE is_active=TRUE
      AND lower(btrim(delivery_zone))=$1 ORDER BY name LIMIT 1`,[zoneKey(zone)])).rows[0]?.delivery_zone;
    check(canonical,422,'Choose an active configured delivery zone');
    const before=(await db.query(`SELECT * FROM departure_status_publications WHERE departure_date=$1 AND departure_run=$2 AND zone_key=$3 FOR UPDATE`,[day,run,zoneKey(canonical)])).rows[0];
    if(before)before.departure_date=day; // DATE must stay a calendar date in audit JSON, not a UTC instant.
    check((before?.version??0)===version,409,'Status changed. Refresh before publishing');
    const signature=(await planSignatures(db,[day])).get(`${day}/${run}`);
    check(signature===body.plan_signature,409,'Resources or bookings changed. Refresh and review the plan before publishing');
    check((await db.query('SELECT clock_timestamp()<$1::timestamptz AS future',[departureTime(day,run)])).rows[0].future,409,'This departure has closed');
    const saved=(await db.query(`INSERT INTO departure_status_publications(departure_date,departure_run,delivery_zone,status,note,plan_signature,published_by)
      VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (departure_date,departure_run,zone_key) DO UPDATE SET
      status=EXCLUDED.status,note=EXCLUDED.note,delivery_zone=EXCLUDED.delivery_zone,plan_signature=EXCLUDED.plan_signature,
      published_by=EXCLUDED.published_by,published_at=clock_timestamp(),version=departure_status_publications.version+1 RETURNING *`,[day,run,canonical,body.status,note,signature,actor.id])).rows[0];
    saved.departure_date=day;
    await audit(db,actor,'departure_status',String(saved.id),before??null,saved);
    return {status:saved.status,version:saved.version,published_at:saved.published_at};
  });
}

export async function departureStatusHistory(pool,query) {
  bodyObject(query,['date','run','delivery_zone']);
  const {day,zone,run}=slotInput(query);
  return (await pool.query(`SELECT a.id,a.created_at,u.full_name AS actor_name,a.before_value->>'status' AS previous_status,
    a.after_value->>'status' AS status,a.after_value->>'note' AS note,(a.after_value->>'version')::int AS version
    FROM configuration_audit_records a LEFT JOIN app_users u ON u.id=a.actor_id WHERE a.entity_type='departure_status'
    AND a.after_value->>'departure_run'=$2 AND (a.after_value->>'departure_date')::date=$1
    AND lower(btrim(a.after_value->>'delivery_zone'))=$3 ORDER BY a.id DESC LIMIT 50`,[day,run,zoneKey(zone)])).rows;
}
