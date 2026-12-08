import {transaction} from './deliveries.js';
import {SCHEDULING_LOCK} from './trips.js';
import {notifyStatus,orderReferences} from './statusNotifications.js';

// Optional time is for deterministic server-side testing; there is no public
// endpoint that accepts a clock or recipient override.
export async function notifyOverdueDeliveries(pool,now=null) {
  return transaction(pool,async db=>{
    await db.query('SELECT pg_advisory_xact_lock($1)',[SCHEDULING_LOCK]);
    const schedules=(await db.query(`
      SELECT s.id,s.scheduled_end,r.id AS request_id,r.requested_by,r.customer_name,r.so_number,r.po_number,r.po_numbers,
        b.id AS batch_id,b.batch_number,b.do_number
      FROM delivery_schedules s JOIN delivery_requests r ON r.id=s.delivery_request_id
      LEFT JOIN delivery_batches b ON b.id=s.batch_id
      WHERE s.status IN ('PLANNED','IN_PROGRESS') AND r.status='APPROVED'
        AND (b.id IS NULL OR b.status='OPEN')
        AND s.scheduled_end<coalesce($1::timestamptz,statement_timestamp())
        AND NOT EXISTS(SELECT 1 FROM request_status_notifications n WHERE n.event_key='delivery-overdue:'||s.id)
      ORDER BY s.scheduled_end,s.id LIMIT 200
      FOR SHARE OF s,r`,[now?.toISOString()??null])).rows;
    if(!schedules.length)return 0;
    const logistics=(await db.query("SELECT id FROM app_users WHERE role='LOGISTICS' AND is_active ORDER BY id")).rows;
    for(const schedule of schedules){
      const request={...schedule,id:schedule.request_id};
      const batch=schedule.batch_id?{id:schedule.batch_id,batch_number:schedule.batch_number,do_number:schedule.do_number}:null;
      await notifyStatus(db,[schedule.requested_by,...logistics.map(user=>user.id)],schedule.request_id,
        `delivery-overdue:${schedule.id}`,'DELIVERY_OVERDUE',orderReferences(request,batch),{
          customer_name:schedule.customer_name,schedule_id:schedule.id,scheduled_end:schedule.scheduled_end,
          message:'This delivery has passed its scheduled end time and is still recorded as incomplete. Please confirm the delivery status with Logistics.',
        });
    }
    return schedules.length;
  });
}

// Started by each server entrypoint. Database locking and event keys also
// protect against duplicate reminders when more than one process is running.
export function startOverdueNotifier(pool) {
  let stopped=false,running=null;
  function run() {
    if(stopped||running)return;
    running=notifyOverdueDeliveries(pool)
      .catch(error=>console.error('Overdue notification check failed:',error.code??error.name))
      .finally(()=>{running=null;});
  }
  const timer=setInterval(run,60000);
  timer.unref();
  run();
  return async()=>{
    stopped=true;
    clearInterval(timer);
    if(running)await running;
  };
}
