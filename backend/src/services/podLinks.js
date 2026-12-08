import { randomBytes } from 'node:crypto';
import { check } from '../errors.js';
import { hashToken } from '../auth.js';
import { transaction } from './deliveries.js';
import { SCHEDULING_LOCK } from './trips.js';

// How long a driver link stays usable. Revoked or used links die sooner.
// Temporary default of 72 hours, waiting for confirmation from Felicia. Override with POD_LINK_TTL_HOURS.
export const LINK_TTL_HOURS = Number(process.env.POD_LINK_TTL_HOURS ?? 72);

// Production must use a configured HTTPS address. Localhost is allowed in development only.
export function publicBaseUrl() {
  let url;
  try { url = new URL(process.env.PUBLIC_BASE_URL || 'http://localhost:5173'); }
  catch { check(false, 500, 'PUBLIC_BASE_URL must be a valid URL'); }
  check(['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash, 500, 'Invalid PUBLIC_BASE_URL');
  check(process.env.NODE_ENV !== 'production' || (process.env.PUBLIC_BASE_URL && url.protocol === 'https:'), 500, 'PUBLIC_BASE_URL must be an HTTPS URL in production');
  return url.href.replace(/\/+$/, '');
}

// Secrets are stored hashed, exactly like api_access_tokens.token_hash.
export const newSecret = () => randomBytes(32).toString('hex');

// Logistics creates one live link for a schedule. Any earlier live link is revoked
// in the same transaction, so the partial unique index can never be violated.
export async function createLink(pool, actor, scheduleId) {
  return transaction(pool, db => createLinkInTransaction(db, actor, scheduleId));
}

export async function createLinkInTransaction(db, actor, scheduleId) {
  const base = publicBaseUrl();
  check(Number.isFinite(LINK_TTL_HOURS) && LINK_TTL_HOURS > 0 && LINK_TTL_HOURS <= 720, 500, 'POD_LINK_TTL_HOURS must be greater than zero and at most 720');
  const secret = newSecret();
  await db.query('SELECT pg_advisory_xact_lock($1)', [SCHEDULING_LOCK]);
  const schedule = (await db.query('SELECT * FROM delivery_schedules WHERE id=$1 FOR UPDATE', [scheduleId])).rows[0];
  check(schedule, 404, 'Schedule not found');
  check(['PLANNED', 'IN_PROGRESS'].includes(schedule.status), 409, 'A closed schedule cannot receive a new link');
  if (schedule.transport_mode === 'OUTSOURCED') {
    check(schedule.external_driver_name && /^\+[1-9]\d{7,14}$/.test(schedule.external_driver_phone ?? ''),422,'External driver name and phone are required for a POD link');
  } else {
    check(schedule.driver_id, 422, 'Assign a driver before creating a link');
    check((await db.query("SELECT 1 FROM app_users WHERE id=$1 AND role='DRIVER' AND is_active=TRUE", [schedule.driver_id])).rowCount, 422, 'Active driver required');
  }
  await db.query('UPDATE pod_links SET revoked_at=NOW() WHERE schedule_id=$1 AND used_at IS NULL AND revoked_at IS NULL', [scheduleId]);
  const link = (await db.query(`INSERT INTO pod_links(schedule_id,token_hash,expires_at,created_by)
    VALUES ($1,$2,NOW()+($3 || ' hours')::interval,$4) RETURNING id,schedule_id,expires_at`, [scheduleId, hashToken(secret), LINK_TTL_HOURS, actor.id])).rows[0];
  // Returned once; never log or store the raw secret.
  return {...link, url: `${base}/pod/${secret}`, expires_in_hours: LINK_TTL_HOURS};

}

// Staff can end a link before it is used.
export async function revokeLink(pool, scheduleId) {
  return transaction(pool, async db => {
    await db.query('SELECT pg_advisory_xact_lock($1)', [SCHEDULING_LOCK]);
    await db.query('SELECT id FROM delivery_schedules WHERE id=$1 FOR UPDATE', [scheduleId]);
    const row = (await db.query('UPDATE pod_links SET revoked_at=NOW() WHERE schedule_id=$1 AND used_at IS NULL AND revoked_at IS NULL RETURNING id', [scheduleId])).rows[0];
    check(row, 404, 'No live link for this schedule');
    return {revoked: true, schedule_id: scheduleId};
  });
}

// Resolve a secret to its schedule. Returns null when the link is unusable,
// so callers can answer with one message and never reveal which case applied.
export async function resolveLink(pool, secret) {
  if (typeof secret !== 'string' || !/^[a-f0-9]{64}$/.test(secret)) return null;
  const row = (await pool.query(`SELECT l.id AS link_id, l.expires_at, s.id AS schedule_id, s.status,
      s.driver_id, s.delivery_request_id
    FROM pod_links l JOIN delivery_schedules s ON s.id=l.schedule_id
    LEFT JOIN app_users d ON d.id=s.driver_id AND d.role='DRIVER' AND d.is_active=TRUE
    WHERE (d.id IS NOT NULL OR (s.transport_mode='OUTSOURCED' AND s.external_driver_name IS NOT NULL AND s.external_driver_phone IS NOT NULL)) AND l.token_hash=$1 AND l.used_at IS NULL AND l.revoked_at IS NULL AND l.expires_at>clock_timestamp()`, [hashToken(secret)])).rows[0];
  if (!row) return null;
  if (!['PLANNED', 'IN_PROGRESS'].includes(row.status)) return null;
  return row;
}
