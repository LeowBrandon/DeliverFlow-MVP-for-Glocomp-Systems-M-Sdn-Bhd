import { createHash } from 'node:crypto';
import { check } from './errors.js';

export const hashToken = token => createHash('sha256').update(token).digest('hex');
export function authenticate(db) {
  return async (req, res, next) => {
    try {
      const match = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization ?? '');
      check(match, 401, 'Valid bearer token required');
      const {rows} = await db.query(`SELECT u.id, u.full_name, u.email, u.role
        FROM api_access_tokens t JOIN app_users u ON u.id=t.user_id
        WHERE t.token_hash=$1 AND t.revoked_at IS NULL AND t.expires_at>NOW() AND u.is_active=TRUE`, [hashToken(match[1])]);
      check(rows.length === 1, 401, 'Invalid or expired token');
      req.user = rows[0];
      next();
    } catch (error) { next(error); }
  };
}
export const allow = (...roles) => (req, res, next) => {
  try { check(roles.includes(req.user.role), 403, 'Role is not permitted'); next(); }
  catch (error) { next(error); }
};
export async function authorizeActor(db, actor, roles, message = 'Role is not permitted') {
  check(actor && roles.includes(actor.role), 403, message);
  const current = (await db.query('SELECT id, full_name, email, role, is_active FROM app_users WHERE id=$1 FOR SHARE', [actor.id])).rows[0];
  check(current?.is_active && roles.includes(current.role), 403, message);
  return current;
}
