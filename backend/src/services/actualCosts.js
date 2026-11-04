import {check} from '../errors.js';
import {bodyObject,text} from '../validation.js';
import {transaction} from './deliveries.js';
import {SCHEDULING_LOCK} from './trips.js';
import {audit} from './configuration.js';

export function actualCostInput(body) {
  bodyObject(body,['actual_cost_rm','invoice_reference','notes','expected_version','change_reason']);
  // Decimal strings avoid floating-point rounding and reject exponent notation.
  check(typeof body.actual_cost_rm==='string'&&/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/.test(body.actual_cost_rm),400,'Enter an RM amount from 0 to 9,999,999,999.99 with at most two decimals');
  check(Number.isSafeInteger(body.expected_version)&&body.expected_version>=0,400,'Load the current cost version before saving');
  const optional=(value,name,max)=>value==null||value===''?null:text(value,name,max);
  const [whole,fraction='']=body.actual_cost_rm.split('.');
  return {actual_cost_rm:whole+'.'+fraction.padEnd(2,'0'),expected_version:body.expected_version,
    invoice_reference:optional(body.invoice_reference,'Invoice reference',150),notes:optional(body.notes,'Cost notes',1000),
    change_reason:body.expected_version>0?text(body.change_reason,'Reason for correcting the actual cost',1000):optional(body.change_reason,'Change reason',1000)};
}
async function authorize(db,actor,write=false) {
  const user=(await db.query('SELECT id,role,is_active FROM app_users WHERE id=$1 FOR SHARE',[actor.id])).rows[0];
  check(user?.is_active&&(write?user.role==='LOGISTICS':['LOGISTICS','MANAGEMENT','ADMIN'].includes(user.role)),403,write?'Only Logistics can record actual costs':'Actual cost access is not permitted');
}
export async function actualCostDetail(pool,actor,scheduleId) {
  await authorize(pool,actor);
  check((await pool.query('SELECT 1 FROM delivery_schedules WHERE id=$1',[scheduleId])).rowCount,404,'Schedule not found');
  return (await pool.query(`SELECT $1::bigint::text AS schedule_id,
    (SELECT to_jsonb(c)||jsonb_build_object('actual_cost_rm',c.actual_cost_rm::text,'recorder_name',u.full_name,'schedule_id',c.schedule_id::text,'updated_by',c.updated_by::text) FROM delivery_actual_costs c JOIN app_users u ON u.id=c.updated_by WHERE c.schedule_id=$1) AS cost,
    (SELECT coalesce(jsonb_agg(to_jsonb(h)||jsonb_build_object('actual_cost_rm',h.actual_cost_rm::text,'recorder_name',u.full_name,'id',h.id::text,'schedule_id',h.schedule_id::text,'recorded_by',h.recorded_by::text) ORDER BY h.version DESC),'[]'::jsonb)
      FROM delivery_actual_cost_history h JOIN app_users u ON u.id=h.recorded_by WHERE h.schedule_id=$1) AS history`,[scheduleId])).rows[0];
}
export async function saveActualCost(pool,actor,scheduleId,body) {
  const input=actualCostInput(body);
  return transaction(pool,async db=>{
    await db.query('SELECT pg_advisory_xact_lock($1)',[SCHEDULING_LOCK]);
    await authorize(db,actor,true);
    const schedule=(await db.query('SELECT * FROM delivery_schedules WHERE id=$1 FOR UPDATE',[scheduleId])).rows[0];
    check(schedule,404,'Schedule not found');
    const request=(await db.query('SELECT status FROM delivery_requests WHERE id=$1 FOR SHARE',[schedule.delivery_request_id])).rows[0];
    check(['APPROVED','CANCELLED'].includes(request?.status),409,'Actual costs require an approved arrangement or its cancelled history');
    const previous=(await db.query('SELECT * FROM delivery_actual_costs WHERE schedule_id=$1 FOR UPDATE',[scheduleId])).rows[0]??null;
    check((previous?.version??0)===input.expected_version,409,'Actual cost changed. Refresh and check it before saving');
    const version=input.expected_version+1;
    const saved=(await db.query(`INSERT INTO delivery_actual_costs(schedule_id,actual_cost_rm,invoice_reference,notes,version,updated_by)
      VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(schedule_id) DO UPDATE SET actual_cost_rm=EXCLUDED.actual_cost_rm,invoice_reference=EXCLUDED.invoice_reference,
      notes=EXCLUDED.notes,version=EXCLUDED.version,updated_by=EXCLUDED.updated_by,updated_at=clock_timestamp() RETURNING *`,[scheduleId,input.actual_cost_rm,input.invoice_reference,input.notes,version,actor.id])).rows[0];
    await db.query(`INSERT INTO delivery_actual_cost_history(schedule_id,version,actual_cost_rm,invoice_reference,notes,change_reason,recorded_by)
      VALUES($1,$2,$3,$4,$5,$6,$7)`,[scheduleId,version,input.actual_cost_rm,input.invoice_reference,input.notes,input.change_reason,actor.id]);
    await audit(db,actor,'delivery_actual_cost',scheduleId,previous,{...saved,change_reason:input.change_reason});
    return saved;
  });
}
