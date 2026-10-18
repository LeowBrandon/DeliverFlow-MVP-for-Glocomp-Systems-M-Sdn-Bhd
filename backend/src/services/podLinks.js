import { randomBytes } from 'node:crypto';
import { check, HttpError } from '../errors.js';
import { hashToken } from '../auth.js';
import { transaction } from './deliveries.js';

// How long a driver link stays usable. Revoked or used links die sooner.
// Temporary default of 72 hours, waiting for confirmation from Felicia. Override with POD_LINK_TTL_HOURS.
export const LINK_TTL_HOURS = Number(process.env.POD_LINK_TTL_HOURS ?? 72);

// Production must use a configured HTTPS address. Localhost is allowed in development only.
export function publicBaseUrl() {
  const base = process.env.PUBLIC_BASE_URL;
  if (process.env.NODE_ENV === 'production') {
    check(base && base.startsWith('https://'), 500, 'PUBLIC_BASE_URL must be an HTTPS URL in production');
  }
  return (base || '[localhost](http://localhost:5173)').replace(/\/+$/, '');
}

// Secrets are stored hashed, exactly like api_access_tokens.token_hash.
export const newSecret = () => randomBytes(32).toString('hex');

// Logistics creates one live link for a schedule. Any earlier live link is revoked
// in the same transaction, so the partial unique index can never be violated.
export async function createLink(pool, actor, scheduleId) {
  const secret = newSecret();
  return transaction(pool, async db => {
    const schedule = (await db.query('SELECT * FROM delivery_schedules WHERE id=$1 FOR UPDATE', [scheduleId])).rows[0];
    check(schedule, 404, 'Schedule not found');
    check(['PLANNED', 'IN_PROGRESS'].includes(schedule.status), 409, 'A closed schedule cannot receive a new link');
    check(schedule.driver_id, 422, 'Assign a driver before creating a link');
    await db.query('UPDATE pod_links SET revoked_at=NOW() WHERE schedule_id=$1 AND used_at IS NULL AND revoked_at IS NULL', [scheduleId]);
    const link = (await db.query(`INSERT INTO pod_links(schedule_id,token_hash,expires_at,created_by)
      VALUES ($1,$2,NOW()+($3 || ' hours')::interval,$4) RETURNING id,schedule_id,expires_at`, [scheduleId, hashToken(secret), LINK_TTL_HOURS, actor.id])).rows[0];
    // The raw secret is returned once and never stored.
        // Returned once. Never log it, because it works like a password.
    return {...link, url: `${publicBaseUrl()}/pod/${secret}`, expires_in_hours: LINK_TTL_HOURS};

  });
}

// Staff can end a link before it is used.
export async function revokeLink(pool, scheduleId) {
  const row = (await pool.query('UPDATE pod_links SET revoked_at=NOW() WHERE schedule_id=$1 AND used_at IS NULL AND revoked_at IS NULL RETURNING id', [scheduleId])).rows[0];
  check(row, 404, 'No live link for this schedule');
  return {revoked: true, schedule_id: scheduleId};
}

// Resolve a secret to its schedule. Returns null when the link is unusable,
// so callers can answer with one message and never reveal which case applied.
export async function resolveLink(pool, secret) {
  if (typeof secret !== 'string' || !/^[a-f0-9]{64}$/.test(secret)) return null;
  const row = (await pool.query(`SELECT l.id AS link_id, l.expires_at, s.id AS schedule_id, s.status,
      s.driver_id, s.delivery_request_id
    FROM pod_links l JOIN delivery_schedules s ON s.id=l.schedule_id
    WHERE l.token_hash=$1 AND l.used_at IS NULL AND l.revoked_at IS NULL AND l.expires_at>NOW()`, [hashToken(secret)])).rows[0];
  if (!row) return null;
  if (!['PLANNED', 'IN_PROGRESS'].includes(row.status)) return null;
  return row;
}
