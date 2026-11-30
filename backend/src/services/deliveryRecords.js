import {check} from '../errors.js';
import {bodyObject,date,id,text} from '../validation.js';

const staffRoles=['LOGISTICS','MANAGEMENT','ADMIN'],requesterRoles=['SALES','PROCUREMENT','PRODUCT'];
const enums={approval_status:['DRAFT','PENDING','APPROVED','REJECTED','CANCELLED'],delivery_type:['NORMAL','PROJECT'],
 progress:['NOT_SCHEDULED','SCHEDULED','PARTIALLY_COMPLETED','COMPLETED'],pod_status:['NOT_SUBMITTED','COMPLETED','FAILED'],transport_mode:['INTERNAL','OUTSOURCED'],date_type:['REQUESTED','SCHEDULED','POD']};
export function recordFilters(query,operational) {
 bodyObject(query,['q','zone','driver','vehicle','provider','from','to','after','limit',...Object.keys(enums)]);
 const input={};for(const [key,values] of Object.entries(enums)) {
  const value=query[key]??'';check(typeof value==='string'&&(value===''||values.includes(value)),400,`Invalid ${key}`);input[key]=value;
 }
 input.date_type||='REQUESTED';
 for(const key of ['q','zone','driver','vehicle','provider'])input[key]=query[key]==null||query[key]===''?'':text(query[key],key,key==='q'?200:100);
 check(operational||!['driver','vehicle','provider'].some(key=>input[key]),403,'Resource filters are limited to operational staff');
 for(const key of ['from','to'])input[key]=query[key]==null||query[key]===''?null:date(query[key]);
 check(!input.from||!input.to||input.from<=input.to,400,'From date must not be after To date');
 check(query.limit===undefined||typeof query.limit==='string'&&/^[1-9]\d?$|^100$/.test(query.limit),400,'Limit must be 1–100');input.limit=query.limit===undefined?50:Number(query.limit);
 input.after=null;
 if(query.after!==undefined&&query.after!=='') {
  check(typeof query.after==='string'&&query.after.length<=160&&/^[A-Za-z0-9_-]+$/.test(query.after),400,'Invalid records cursor');
  let cursor;try{cursor=JSON.parse(Buffer.from(query.after,'base64url').toString());}catch{check(false,400,'Invalid records cursor');}
  check(Array.isArray(cursor)&&cursor.length===3&&[0,1,2].includes(cursor[1]),400,'Invalid records cursor');id(cursor[0]);id(cursor[2]);input.after=cursor;
 }
 return input;
}

// One database statement supplies filtered entries, total, facets and page.
// The actor scope is applied before all joins and all caller-controlled filters.
const SQL=`WITH visible AS (
 SELECT r.* FROM delivery_requests r WHERE ($1::bigint IS NULL OR r.requested_by=$1)
), scoped AS (
 SELECT r.* FROM visible r WHERE ($2::text='' OR r.status=$2) AND ($3::text='' OR r.delivery_type=$3) AND ($4::text='' OR r.delivery_zone=$4)
 AND ($11::text<>'REQUESTED' OR (($9::date IS NULL OR r.requested_date>=$9) AND ($10::date IS NULL OR r.requested_date<=$10)))
), progress AS (
 SELECT r.id,CASE WHEN b.total>0 THEN CASE WHEN b.done=b.total THEN 'COMPLETED' WHEN b.done>0 THEN 'PARTIALLY_COMPLETED' WHEN b.planned>0 THEN 'SCHEDULED' ELSE 'NOT_SCHEDULED' END
 ELSE CASE WHEN EXISTS(SELECT 1 FROM delivery_schedules s WHERE s.delivery_request_id=r.id AND s.batch_id IS NULL AND s.status='COMPLETED') THEN 'COMPLETED'
 WHEN EXISTS(SELECT 1 FROM delivery_schedules s WHERE s.delivery_request_id=r.id AND s.batch_id IS NULL AND s.status IN ('PLANNED','IN_PROGRESS')) THEN 'SCHEDULED' ELSE 'NOT_SCHEDULED' END END AS request_progress
 FROM scoped r CROSS JOIN LATERAL(
  SELECT count(*) AS total,count(*) FILTER(WHERE last.status='COMPLETED') AS done,count(*) FILTER(WHERE last.status IN ('PLANNED','IN_PROGRESS')) AS planned
  FROM delivery_batches b LEFT JOIN LATERAL(SELECT status FROM delivery_schedules s WHERE s.batch_id=b.id ORDER BY s.id DESC LIMIT 1) last ON TRUE
  WHERE b.delivery_request_id=r.id AND b.status='OPEN'
 ) b
), entries AS (
 SELECT r.id AS request_key,2 AS rank,s.id AS entry_key,s.id AS schedule_key,s.batch_id AS batch_key,s.scheduled_start,s.scheduled_end,s.status AS schedule_status,
 s.transport_mode,s.driver_id,s.vehicle_id,coalesce(d.full_name,s.external_driver_name) AS driver_name,v.plate_number,s.provider_name
 FROM scoped r JOIN delivery_schedules s ON s.delivery_request_id=r.id LEFT JOIN app_users d ON d.id=s.driver_id LEFT JOIN vehicles v ON v.id=s.vehicle_id
 UNION ALL
 SELECT r.id,1,b.id,NULL::bigint,b.id,NULL::timestamptz,NULL::timestamptz,'NOT_SCHEDULED',NULL::varchar,NULL::bigint,NULL::bigint,NULL::varchar,NULL::varchar,NULL::varchar
 FROM scoped r JOIN delivery_batches b ON b.delivery_request_id=r.id AND b.status='OPEN' WHERE NOT EXISTS(SELECT 1 FROM delivery_schedules s WHERE s.batch_id=b.id)
 UNION ALL
 SELECT r.id,0,r.id,NULL::bigint,NULL::bigint,NULL::timestamptz,NULL::timestamptz,'NOT_SCHEDULED',NULL::varchar,NULL::bigint,NULL::bigint,NULL::varchar,NULL::varchar,NULL::varchar
 FROM scoped r WHERE NOT EXISTS(SELECT 1 FROM delivery_schedules s WHERE s.delivery_request_id=r.id) AND NOT EXISTS(SELECT 1 FROM delivery_batches b WHERE b.delivery_request_id=r.id AND b.status='OPEN')
), enriched AS (
 SELECT e.request_key,e.rank,e.entry_key,concat(e.rank,':',e.entry_key) AS record_key,r.id::text AS request_id,e.schedule_key::text AS schedule_id,e.batch_key::text AS batch_id,
 r.customer_name,r.delivery_address,r.delivery_zone,r.delivery_type,r.status AS approval_status,progress.request_progress,
 to_char(r.requested_date,'YYYY-MM-DD') AS requested_date,to_char(b.requested_date,'YYYY-MM-DD') AS batch_requested_date,
 e.scheduled_start,e.scheduled_end,e.schedule_status,e.transport_mode,e.driver_id::text AS driver_id,e.vehicle_id::text AS vehicle_id,e.driver_name,e.plate_number,e.provider_name,
 CASE WHEN jsonb_typeof(p.order_snapshot)='object' THEN p.order_snapshot->>'so_number' ELSE r.so_number END AS so_number,
 CASE WHEN jsonb_typeof(p.order_snapshot->'po_numbers')='array' THEN p.order_snapshot->'po_numbers'
 WHEN jsonb_typeof(p.order_snapshot)='object' THEN CASE WHEN p.order_snapshot->>'po_number' IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(p.order_snapshot->>'po_number') END ELSE to_jsonb(r.po_numbers) END AS po_numbers,
 CASE WHEN jsonb_typeof(p.order_snapshot)='object' THEN p.order_snapshot->>'do_number' ELSE b.do_number END AS do_number,
 b.batch_number,p.id::text AS pod_id,p.submitted_at AS pod_submitted_at,
 CASE WHEN p.outcome='COMPLETED' THEN 'COMPLETED' WHEN p.outcome='CANCELLED' THEN 'FAILED' ELSE 'NOT_SUBMITTED' END AS pod_status,
 coalesce(jsonb_typeof(p.order_snapshot)='object',false) AS has_order_snapshot,
 CASE $11::text WHEN 'POD' THEN (p.submitted_at AT TIME ZONE 'Asia/Kuala_Lumpur')::date WHEN 'SCHEDULED' THEN (e.scheduled_start AT TIME ZONE 'Asia/Kuala_Lumpur')::date ELSE r.requested_date END AS filter_date
 FROM entries e JOIN scoped r ON r.id=e.request_key JOIN progress ON progress.id=r.id LEFT JOIN delivery_batches b ON b.id=e.batch_key AND b.delivery_request_id=r.id
 LEFT JOIN LATERAL(SELECT id,outcome,submitted_at,order_snapshot FROM pod_submissions p WHERE p.schedule_id=e.schedule_key ORDER BY p.id DESC LIMIT 1)p ON TRUE
), filtered AS (
 SELECT * FROM enriched e WHERE ($5::text='' OR strpos(lower(concat_ws(' ',e.customer_name,e.delivery_address,e.delivery_zone,e.so_number,(SELECT string_agg(value,' ') FROM jsonb_array_elements_text(e.po_numbers)),e.do_number,e.request_id,
 'DF-'||lpad(e.request_id,greatest(4,length(e.request_id)),'0'))),lower($5))>0)
 AND ($6::text='' OR e.request_progress=$6) AND ($7::text='' OR e.pod_status=$7) AND ($8::text='' OR e.transport_mode=$8)
 AND ($9::date IS NULL OR e.filter_date>=$9) AND ($10::date IS NULL OR e.filter_date<=$10)
 AND ($12::text='' OR strpos(lower(concat_ws(' ',e.driver_name,e.driver_id)),lower($12))>0)
 AND ($13::text='' OR strpos(lower(concat_ws(' ',e.plate_number,e.vehicle_id)),lower($13))>0)
 AND ($14::text='' OR strpos(lower(coalesce(e.provider_name,'')),lower($14))>0)
), page AS (
 SELECT * FROM filtered WHERE ($15::bigint IS NULL OR (request_key,rank,entry_key)<($15,$16::int,$17::bigint)) ORDER BY request_key DESC,rank DESC,entry_key DESC LIMIT $18::int
)
SELECT (SELECT count(*)::text FROM filtered) AS total_records,
 (SELECT coalesce(jsonb_agg(to_jsonb(p)-'filter_date'||jsonb_build_object('request_key',p.request_key::text,'entry_key',p.entry_key::text) ORDER BY request_key DESC,rank DESC,entry_key DESC),'[]'::jsonb) FROM page p) AS rows,
 (SELECT coalesce(jsonb_agg(zone ORDER BY zone),'[]'::jsonb) FROM (SELECT DISTINCT delivery_zone AS zone FROM visible WHERE delivery_zone IS NOT NULL AND btrim(delivery_zone)<>'')z) AS zones`;

export async function deliveryRecords(db,actor,query) {
 const operational=staffRoles.includes(actor.role);check(operational||requesterRoles.includes(actor.role),403,'Delivery record access is not permitted');
 const f=recordFilters(query,operational),after=f.after??[null,0,null];
 const result=(await db.query(SQL,[operational?null:actor.id,f.approval_status,f.delivery_type,f.zone,f.q,f.progress,f.pod_status,f.transport_mode,f.from,f.to,f.date_type,f.driver,f.vehicle,f.provider,...after,f.limit+1])).rows[0];
 const extra=result.rows.length>f.limit,rows=result.rows.slice(0,f.limit),last=rows.at(-1);
 const next_after=extra?Buffer.from(JSON.stringify([last.request_id,last.rank,String(last.entry_key)])).toString('base64url'):null;
 return {rows:rows.map(row=>{const {request_key,rank,entry_key,...safe}=row;if(!operational)for(const field of ['driver_id','vehicle_id','driver_name','plate_number','provider_name'])delete safe[field];return safe;}),
  next_after,total_records:result.total_records,zones:result.zones,date_type:f.date_type,timezone:'Asia/Kuala_Lumpur'};
}
