import {createHash} from 'node:crypto';
import {check} from '../errors.js';
import {bodyObject,date,text} from '../validation.js';
import {transaction} from './deliveries.js';
import {SCHEDULING_LOCK} from './trips.js';
import {audit} from './configuration.js';

export const localDay=value=>new Date(+new Date(value)+8*3600000).toISOString().slice(0,10);
export const nextDay=day=>new Date(Date.parse(day+'T00:00:00Z')+86400000).toISOString().slice(0,10);
export const staff=actor=>['LOGISTICS','MANAGEMENT','ADMIN'].includes(actor.role);
const keyFor=(r,b)=>b?'batch:'+b:'request:'+r;
const driverKey=s=>s.driver_id?'internal:'+s.driver_id:s.external_driver_name?
 'external:'+createHash('sha256').update((s.external_driver_phone??'')+'|'+s.external_driver_name).digest('hex'):null;
export const JOB_SQL=`WITH jobs AS (
 SELECT r.id::text AS request_id,r.requested_by,r.status AS request_status,r.customer_name,r.delivery_address,r.so_number,r.po_number,r.requirements,
 b.id::text AS batch_id,b.do_number,b.batch_number,b.packages,to_char(b.requested_date,'YYYY-MM-DD') AS requested_date
 FROM delivery_requests r JOIN delivery_batches b ON b.delivery_request_id=r.id AND b.status='OPEN'
 UNION ALL
 SELECT r.id::text,r.requested_by,r.status,r.customer_name,r.delivery_address,r.so_number,r.po_number,r.requirements,
 NULL::text,NULL::text,NULL::integer,r.packages,to_char(r.requested_date,'YYYY-MM-DD')
 FROM delivery_requests r WHERE NOT EXISTS(SELECT 1 FROM delivery_batches b WHERE b.delivery_request_id=r.id AND b.status='OPEN')
) SELECT j.*,f.source_schedule_id::text AS override_source,f.retry_date::text,f.note AS retry_note,
 COALESCE(h.history,'[]'::jsonb) AS history
 FROM jobs j LEFT JOIN delivery_followup_dates f ON f.job_key=CASE WHEN j.batch_id IS NULL THEN 'request:'||j.request_id ELSE 'batch:'||j.batch_id END
 LEFT JOIN LATERAL (
  SELECT jsonb_agg(jsonb_build_object('id',s.id::text,'status',s.status,'scheduled_start',s.scheduled_start,'scheduled_end',s.scheduled_end,
   'driver_id',s.driver_id::text,'driver_name',COALESCE(u.full_name,s.external_driver_name,s.provider_name,'Unassigned'),
   'external_driver_name',s.external_driver_name,'external_driver_phone',s.external_driver_phone,'provider_name',s.provider_name,
   'vehicle',COALESCE(v.plate_number,s.provider_name),'outcome',p.outcome,'submitted_at',p.submitted_at,'notes',p.notes,
   'failure_reason',fr.label,'pod_id',p.id::text,'media_count',(SELECT count(*) FROM pod_photos ph WHERE ph.pod_submission_id=p.id)) ORDER BY s.id) AS history
  FROM delivery_schedules s LEFT JOIN app_users u ON u.id=s.driver_id LEFT JOIN vehicles v ON v.id=s.vehicle_id
  LEFT JOIN LATERAL(SELECT * FROM pod_submissions p WHERE p.schedule_id=s.id ORDER BY p.submitted_at DESC,p.id DESC LIMIT 1)p ON TRUE
  LEFT JOIN pod_failure_records pf ON pf.pod_submission_id=p.id LEFT JOIN delivery_failure_reasons fr ON fr.id=pf.failure_reason_id
  WHERE s.delivery_request_id=j.request_id::bigint AND s.batch_id IS NOT DISTINCT FROM j.batch_id::bigint
 )h ON TRUE
 WHERE j.request_status<>'DRAFT' AND ($1::bigint IS NULL OR EXISTS(SELECT 1 FROM delivery_schedules ds WHERE ds.delivery_request_id=j.request_id::bigint
 AND ds.batch_id IS NOT DISTINCT FROM j.batch_id::bigint AND ds.driver_id=$1)) LIMIT 10001`;

export async function jobs(db,actor){
 const rows=(await db.query(JOB_SQL,[actor.role==='DRIVER'?actor.id:null])).rows;
 check(rows.length<=10000,413,'The reconciliation exceeds 10000 jobs; split the operational dataset before exporting');
 return rows;
}
function recordedState(s,cutoff){
 if(!s)return 'NOT_SCHEDULED';
 if(s.submitted_at&&+new Date(s.submitted_at)<=cutoff)return s.outcome==='COMPLETED'?'COMPLETED':'FAILED';
 if(s.submitted_at&&+new Date(s.submitted_at)>cutoff)return 'PLANNED';
 if(s.status==='COMPLETED')return 'COMPLETED_UNVERIFIED';
 return s.status==='CANCELLED'?'NEEDS_REPLAN':s.status;
}
export function followup(job,now=new Date()){
 const last=job.history.at(-1);
 if(job.request_status!=='APPROVED'||job.history.some(s=>recordedState(s,+now).startsWith('COMPLETED')))return null;
 if(last&&['PLANNED','IN_PROGRESS'].includes(last.status)&&+new Date(last.scheduled_end)>+now)return null;
 if(!last&&job.requested_date>localDay(now))return null;
 const base=last?localDay(last.submitted_at??last.scheduled_end):job.requested_date;
 const hasOverride=job.retry_date&&String(job.override_source??'')===String(last?.id??'');
 return {job_key:keyFor(job.request_id,job.batch_id),request_id:job.request_id,batch_id:job.batch_id,do_number:job.do_number,
  customer_name:job.customer_name,source_schedule_id:last?.id??null,previous_driver:last?.driver_name??'Unassigned',
  due_date:hasOverride?job.retry_date:nextDay(base),date_basis:hasOverride?'CUSTOMER_AGREED':'NEXT_CALENDAR_DAY',
  reason:last?.failure_reason??(last?.outcome==='CANCELLED'?last.notes:null)??(last?.status==='CANCELLED'?'Schedule cancelled; no successful delivery recorded':last?'No completion recorded by the end of the scheduled interval':'No delivery schedule recorded'),
  retry_note:hasOverride?job.retry_note:null,needs_attempt_reconciliation:!!last&&['PLANNED','IN_PROGRESS'].includes(last.status)};
}

export async function dailyReport(db,actor,day,now=new Date()){
 date(day);check(staff(actor)||actor.role==='DRIVER',403,'Daily report access required');
 const all=await jobs(db,actor),end=+new Date(nextDay(day)+'T00:00:00+08:00'),cutoff=Math.min(+now,end-1);
 const rows=[],pending=[],driverMap=new Map();let attempts=0;
 for(const job of all){
  const latest=job.history.at(-1),own=actor.role==='DRIVER'?job.history.filter(s=>String(s.driver_id)===String(actor.id)):job.history;
  const todayAttempts=own.filter(s=>localDay(s.scheduled_start)===day),prior=own.filter(s=>+new Date(s.scheduled_start)<end).at(-1);
  const open=followup(job,now),visible=open&&open.due_date<=day&&(actor.role!=='DRIVER'||String(latest?.driver_id)===String(actor.id));
  if(visible)pending.push(open);
  if(!todayAttempts.length&&!(actor.role!=='DRIVER'&&job.requested_date===day&&['PENDING','APPROVED'].includes(job.request_status))&&!visible)continue;
  const selected=todayAttempts.at(-1)??prior;
  let status=job.request_status==='CANCELLED'?'REQUEST_CANCELLED':job.request_status==='REJECTED'?'REJECTED':job.request_status==='PENDING'?'AWAITING_APPROVAL':recordedState(selected,cutoff);
  if(selected&&localDay(selected.scheduled_start)!==day&&!status.startsWith('COMPLETED'))status=visible?'CARRIED_FORWARD':'NOT_SCHEDULED';
  const packages=Array.isArray(job.packages)?job.packages:[];
  rows.push({job_key:keyFor(job.request_id,job.batch_id),request_id:job.request_id,request_number:'DF-'+job.request_id.padStart(4,'0'),batch_id:job.batch_id,batch_number:job.batch_number,
   do_number:job.do_number,so_number:job.so_number,po_number:job.po_number,customer_name:job.customer_name,delivery_address:job.delivery_address,
   items_summary:packages.map(p=>p.quantity+' '+p.unit).join(', ')||'Items / packages not recorded',requirements:job.requirements,
   status,schedule_id:selected?.id??null,scheduled_start:selected?.scheduled_start??null,scheduled_end:selected?.scheduled_end??null,
   assigned_driver:selected?.driver_name??'Unassigned',assignment_is_previous:!!selected&&localDay(selected.scheduled_start)!==day,
   vehicle:selected?.vehicle??null,failure_reason:selected?.submitted_at&&+new Date(selected.submitted_at)<=cutoff?selected.failure_reason:null,driver_notes:selected?.submitted_at&&+new Date(selected.submitted_at)<=cutoff?selected.notes:null,
   pod_recorded:!!selected?.pod_id&&+new Date(selected.submitted_at)<=cutoff,pod_media_count:selected?.media_count??0,
   followup:(actor.role!=='DRIVER'||String(latest?.driver_id)===String(actor.id))?open:null,
   next_scheduled_start:job.history.find(s=>+new Date(s.scheduled_start)>=end&&s.status!=='CANCELLED'&&(actor.role!=='DRIVER'||String(s.driver_id)===String(actor.id)))?.scheduled_start??null,
   attempts_today:todayAttempts.length});
  attempts+=todayAttempts.length;
  for(const s of todayAttempts){const key=driverKey(s);if(!key)continue;if(!driverMap.has(key))driverMap.set(key,{driver_key:key,driver_name:s.driver_name,assigned_jobs:new Set(),attempts:0,completed_attempts:0});const d=driverMap.get(key);d.assigned_jobs.add(keyFor(job.request_id,job.batch_id));d.attempts++;d.completed_attempts+=recordedState(s,cutoff).startsWith('COMPLETED')?1:0;}
 }
 const returns=(await db.query('SELECT driver_key,reported_at,note FROM delivery_driver_returns WHERE report_day=$1',[day])).rows;
 const drivers=[...driverMap.values()].map(d=>({...d,assigned_jobs:d.assigned_jobs.size,return_status:returns.some(r=>r.driver_key===d.driver_key)?'RETURN_REPORTED':'NOT_CONFIRMED',return_report:returns.find(r=>r.driver_key===d.driver_key)??null}));
 const completed=rows.filter(r=>r.status.startsWith('COMPLETED')).length,cancelled=rows.filter(r=>['REQUEST_CANCELLED','REJECTED'].includes(r.status)).length;
 return {version:'daily-reconciliation-v1',date:day,timezone:'Asia/Kuala_Lumpur',generated_at:now.toISOString(),as_of:new Date(cutoff).toISOString(),scope:actor.role==='DRIVER'?'OWN_DRIVER_MANIFEST':'OPERATIONS',
  summary:{jobs:rows.length,attempts,do_numbers:new Set(rows.map(r=>r.do_number).filter(Boolean)).size,missing_do_numbers:rows.filter(r=>!r.do_number).length,completed,
   completed_without_pod:rows.filter(r=>r.status==='COMPLETED_UNVERIFIED').length,incomplete:rows.length-completed-cancelled,cancelled,followups:pending.length,drivers:drivers.length,driver_returns_unconfirmed:drivers.filter(d=>d.return_status==='NOT_CONFIRMED').length},
  rows,drivers,followups:pending.sort((a,b)=>a.due_date.localeCompare(b.due_date)||a.job_key.localeCompare(b.job_key)),
  actions:[pending.length?`Logistics: review ${pending.length} outstanding planning item(s); confirm customer dates and assign resources.`:'No outstanding follow-up item is due in this view.',
   drivers.some(d=>d.return_status==='NOT_CONFIRMED')?'Cross-check driver return confirmations before closing the day.':'No missing return confirmation among recorded drivers.'],
  limitations:['One row is a delivery batch / DO, or a legacy request without a recorded DO. Repeated attempts are counted separately from jobs.',
   'Current records are reconciled for the selected day. PODs submitted after that day are not treated as completed by that cutoff. Legacy schedule-only completion needs verification; a saved snapshot freezes what was recorded.',
   'Carry-forward is an automatic planning obligation, not a reserved departure. Agreed dates are retained; overdue items remain visible until a new booking or completion. Resource conflicts and approvals still apply.',
   'Driver return is a recorded human confirmation, not GPS evidence. Item summaries use recorded packages; product-level line items and handwritten signatures are not automatically verified.',
   'This report uses recorded data and does not wait for an AI model. Scanned documents do not create operational deliveries automatically.']};
}

export async function setRetryDate(db,actor,jobKey,body,now=new Date()){
 check(staff(actor),403,'Logistics planning access required');bodyObject(body,['date','note','expected_schedule_id']);
 const day=date(body.date),note=text(body.note,'Customer agreement / follow-up note',2000);
 check(day>=localDay(now)&&Date.parse(day)-Date.parse(localDay(now))<=366*86400000,400,'Choose today or a date in the next 366 days');
 check(Object.hasOwn(body,'expected_schedule_id'),400,'Refresh the source attempt before changing its retry date');
 return transaction(db,async tx=>{
  await tx.query('SELECT pg_advisory_xact_lock($1)',[SCHEDULING_LOCK]);
  const job=(await jobs(tx,actor)).find(j=>keyFor(j.request_id,j.batch_id)===jobKey);
  check(job,404,'Delivery follow-up not found');const current=followup(job,now);check(current,409,'This delivery is already completed or has a live booking');
  check(String(current.source_schedule_id??'')===String(body.expected_schedule_id??''),409,'Delivery attempt changed; refresh before setting a date');
  const before=(await tx.query('SELECT * FROM delivery_followup_dates WHERE job_key=$1',[jobKey])).rows[0];
  await tx.query(`INSERT INTO delivery_followup_dates(job_key,source_schedule_id,retry_date,note,updated_by) VALUES($1,$2,$3,$4,$5)
   ON CONFLICT(job_key) DO UPDATE SET source_schedule_id=EXCLUDED.source_schedule_id,retry_date=EXCLUDED.retry_date,note=EXCLUDED.note,updated_by=EXCLUDED.updated_by,updated_at=NOW()`,[jobKey,current.source_schedule_id,day,note,actor.id]);
  await audit(tx,actor,'delivery_followup',jobKey,before??null,{retry_date:day,note,source_schedule_id:current.source_schedule_id});return {saved:true};
 });
}
export async function reportReturn(db,actor,body){
 bodyObject(body,['date','driver_key','note']);const day=date(body.date),note=body.note?text(body.note,'Return confirmation note',2000):null;
 check(day<=localDay(new Date()),400,'Cannot confirm a future driver return');
 const report=await dailyReport(db,actor,day);check(report.drivers.some(d=>d.driver_key===body.driver_key),404,'Driver assignment not found in this daily report');
 return transaction(db,async tx=>{await tx.query(`INSERT INTO delivery_driver_returns(report_day,driver_key,reported_by,note) VALUES($1,$2,$3,$4)
  ON CONFLICT(report_day,driver_key) DO UPDATE SET reported_by=EXCLUDED.reported_by,reported_at=NOW(),note=EXCLUDED.note`,[day,body.driver_key,actor.id,note]);
  await audit(tx,actor,'driver_return',body.driver_key,null,{date:day,note});return {saved:true};});
}
export async function saveSnapshot(db,actor,day){
 check(staff(actor),403,'Daily reconciliation role required');date(day);check(day<=localDay(new Date()),400,'Cannot save a future-day reconciliation');
 return transaction(db,async tx=>{
  await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
  const report=await dailyReport(tx,actor,day),sha=createHash('sha256').update(JSON.stringify(report)).digest('hex');
  return (await tx.query('INSERT INTO daily_reconciliation_snapshots(report_day,created_by,report,sha256) VALUES($1,$2,$3::jsonb,$4) RETURNING id,report_day,created_at,sha256',[day,actor.id,JSON.stringify(report),sha])).rows[0];
 });
}
