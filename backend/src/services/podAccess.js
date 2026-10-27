import {check} from '../errors.js';
import {resolveLink} from './podLinks.js';
import {authorizeSession} from './driverLogin.js';
// Mutation callers already hold SCHEDULING_LOCK. Recheck ownership and session
// validity here, not only in middleware before waiting for that lock.
export async function podAccess(db,access,{lock=false}={}) {
  let resolved;
  if(access.secret){resolved=await resolveLink(db,access.secret);check(resolved,404,'Link is invalid, expired or already used');}
  else {check(access.session,401,'Driver session required');await authorizeSession(db,access.session);}
  const scheduleId=resolved?.schedule_id??access.scheduleId;
  const schedule=(await db.query(`SELECT * FROM delivery_schedules WHERE id=$1 ${lock?'FOR UPDATE':''}`,[scheduleId])).rows[0];
  check(schedule,404,'Delivery not found');
  if(access.session)check(String(schedule.driver_id)===String(access.session.driver_id),404,'Delivery not found');
  if(access.secret)check(await resolveLink(db,access.secret),404,'Link is invalid, expired or already used');
  return {schedule,linkId:resolved?.link_id??null,expiresAt:resolved?.expires_at};
}
