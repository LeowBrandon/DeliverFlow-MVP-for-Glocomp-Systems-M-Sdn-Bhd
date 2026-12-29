import { check } from '../errors.js';
import { hashToken, authorizeActor } from '../auth.js';
import { transaction } from './deliveries.js';
import {audit} from './configuration.js';
import { publicBaseUrl, newSecret } from './podLinks.js';

// A login link travels through chat, so it works once and dies quickly.
export const LOGIN_LINK_TTL_MINUTES = Number(process.env.DRIVER_LOGIN_TTL_MINUTES ?? 15);
export const SESSION_TTL_HOURS = Number(process.env.DRIVER_SESSION_TTL_HOURS ?? 12);

// Logistics, Management or Admin makes a link for one driver.
export async function createLoginLink(pool, actor, driverId) {
  check(['LOGISTICS','MANAGEMENT','ADMIN'].includes(actor.role),403,'Only Logistics, Management or Admin may create driver login links');
  check(Number.isFinite(LOGIN_LINK_TTL_MINUTES)&&LOGIN_LINK_TTL_MINUTES>0&&LOGIN_LINK_TTL_MINUTES<=720,500,'Invalid driver login expiry configuration');
  const base = publicBaseUrl();
  const secret = newSecret();
  return transaction(pool, async db => {
    actor = await authorizeActor(db, actor, ['LOGISTICS','MANAGEMENT','ADMIN'], 'Only Logistics, Management or Admin may create driver login links');
    const driver = (await db.query(
      "SELECT id, full_name FROM app_users WHERE id=$1 AND role='DRIVER' AND is_active=TRUE FOR UPDATE",
      [driverId])).rows[0];
    check(driver, 404, 'Active driver not found');
    const contact = (await db.query(
      'SELECT phone_e164 FROM driver_contacts WHERE driver_id=$1', [driverId])).rows[0];
    // No number on file means no safe delivery channel, so refuse rather than guess.
    check(contact?.phone_e164, 422, 'Please ask Logistics to update your registered phone number.');
    await db.query(`UPDATE driver_login_links SET revoked_at=NOW()
      WHERE driver_id=$1 AND used_at IS NULL AND revoked_at IS NULL`, [driverId]);
    const link = (await db.query(
      `INSERT INTO driver_login_links(driver_id,token_hash,created_by,expires_at)
       VALUES ($1,$2,$3,NOW()+($4 || ' minutes')::interval) RETURNING id,expires_at`,
      [driverId, hashToken(secret), actor.id, LOGIN_LINK_TTL_MINUTES])).rows[0];
    await audit(db,actor,'driver_login_link',link.id,null,{driver_id:driverId,expires_at:link.expires_at});
    // Returned once. Never log it, because it works like a password.
    return {driver_id: driverId, driver_name: driver.full_name, phone_e164: contact.phone_e164,
      url: `${base}/api/driver-login/${secret}`, expires_at: link.expires_at,
      expires_in_minutes: LOGIN_LINK_TTL_MINUTES};
  });
}

// Opening the link spends it and starts one session.
export async function redeemLoginLink(pool, secret) {
  check(Number.isFinite(SESSION_TTL_HOURS)&&SESSION_TTL_HOURS>0&&SESSION_TTL_HOURS<=720,500,'Invalid driver session expiry configuration');
  check(typeof secret === 'string' && /^[a-f0-9]{64}$/.test(secret), 404, 'This login link is not valid');
  return transaction(pool, async db => {
    const link = (await db.query(
      `SELECT l.id, l.driver_id FROM driver_login_links l
       JOIN app_users u ON u.id=l.driver_id AND u.role='DRIVER' AND u.is_active=TRUE
       WHERE l.token_hash=$1 AND l.used_at IS NULL AND l.revoked_at IS NULL
         AND l.expires_at>clock_timestamp() FOR UPDATE`, [hashToken(secret)])).rows[0];
    check(link, 404, 'This login link has expired or was already used');
    await db.query('UPDATE driver_login_links SET used_at=NOW() WHERE id=$1', [link.id]);
    const token = newSecret();
    await db.query(
      `INSERT INTO driver_sessions(driver_id,token_hash,login_link_id,expires_at)
       VALUES ($1,$2,$3,NOW()+($4 || ' hours')::interval)`,
      [link.driver_id, hashToken(token), link.id, SESSION_TTL_HOURS]);
    return {token, driver_id: link.driver_id, expires_in_hours: SESSION_TTL_HOURS};
  });
}

// Every request re-checks the driver, so deactivating them ends access at once.
export async function readSession(pool, token) {
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) return null;
  const row = (await pool.query(
    `SELECT s.id AS session_id, s.driver_id, u.full_name
     FROM driver_sessions s JOIN app_users u ON u.id=s.driver_id
     WHERE s.token_hash=$1 AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()
       AND u.role='DRIVER' AND u.is_active=TRUE`, [hashToken(token)])).rows[0];
  if (!row) return null;
  await pool.query('UPDATE driver_sessions SET last_seen_at=NOW() WHERE id=$1', [row.session_id]);
  return row;
}

export async function logout(pool, token) {
  if (typeof token === 'string' && /^[a-f0-9]{64}$/.test(token)) {
    await pool.query('UPDATE driver_sessions SET revoked_at=NOW() WHERE token_hash=$1 AND revoked_at IS NULL',
      [hashToken(token)]);
  }
  return {logged_out: true};
}

// Reused inside POD transactions; stale cookie middleware cannot authorize a reassigned job.
export async function authorizeSession(db,session) {
  const row=(await db.query(`SELECT s.id FROM driver_sessions s JOIN app_users u ON u.id=s.driver_id
    WHERE s.id=$1 AND s.driver_id=$2 AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()
    AND u.role='DRIVER' AND u.is_active=TRUE FOR SHARE OF s,u`,[session.session_id,session.driver_id])).rows[0];
  check(row,401,'Your session has ended. Please ask Logistics for a new login link');
}
export async function revokeDriverAccess(db,driverId,actorId) {
  const result=await db.query('UPDATE driver_sessions SET revoked_at=NOW(),revoked_by=$2 WHERE driver_id=$1 AND revoked_at IS NULL RETURNING id',[driverId,actorId]);
  await db.query('UPDATE driver_login_links SET revoked_at=NOW() WHERE driver_id=$1 AND used_at IS NULL AND revoked_at IS NULL',[driverId]);
  await db.query('UPDATE api_access_tokens SET revoked_at=NOW() WHERE user_id=$1 AND revoked_at IS NULL',[driverId]);
  await db.query('UPDATE pod_links l SET revoked_at=NOW() FROM delivery_schedules s WHERE s.id=l.schedule_id AND s.driver_id=$1 AND l.used_at IS NULL AND l.revoked_at IS NULL',[driverId]);
  return result.rowCount;
}
// A lost-phone revocation also invalidates unspent login links.
export async function revokeAllSessions(pool,actor,driverId) {
  check(['LOGISTICS','MANAGEMENT','ADMIN'].includes(actor.role),403,'Operational access required');
  return transaction(pool,async db=>{
    actor=await authorizeActor(db,actor,['LOGISTICS','MANAGEMENT','ADMIN'],'Operational access required');
    check((await db.query("SELECT id FROM app_users WHERE id=$1 AND role='DRIVER' FOR UPDATE",[driverId])).rowCount,404,'Driver not found');
    const revoked=await revokeDriverAccess(db,driverId,actor.id);
    await audit(db,actor,'driver_sessions',driverId,null,{action:'revoke_all',revoked});
    return {revoked};
  });
}
