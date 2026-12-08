import {check} from '../errors.js';

// Recheck the active account inside the shared scheduling transaction rather
// than trusting the role captured by route middleware before lock acquisition.
export async function authorizeCarrierStaff(db,actor) {
  const user=(await db.query('SELECT id,role,is_active FROM app_users WHERE id=$1 FOR SHARE',[actor.id])).rows[0];
  check(user?.is_active&&user.role==='LOGISTICS',403,'Only Logistics can record POD on behalf of the delivery team');
}
