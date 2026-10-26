import { check } from '../errors.js';
import { readSession } from '../services/driverLogin.js';

export const SESSION_COOKIE = 'driver_session';

// Reads one cookie without needing cookie-parser.
export function readCookie(req, name) {
  const header = req.headers.cookie ?? '';
  for (const part of header.split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return decodeURIComponent(rest.join('='));
  }
  return null;
}

// HttpOnly so page scripts can never read it. Secure in production. SameSite=Strict
// blocks cross-site sends, which is the main CSRF defence for a cookie auth flow.
export function setSessionCookie(res, token, maxAgeSeconds) {
  const flags = ['Path=/api', 'HttpOnly', 'SameSite=Strict', `Max-Age=${maxAgeSeconds}`];
  if (process.env.NODE_ENV === 'production') flags.push('Secure');
  res.append('Set-Cookie', `${SESSION_COOKIE}=${encodeURIComponent(token)}; ${flags.join('; ')}`);
}

export const clearSessionCookie = res =>
  res.append('Set-Cookie', `${SESSION_COOKIE}=; Path=/api; HttpOnly; SameSite=Strict; Max-Age=0`);

export const readSessionCookie = req => readCookie(req, SESSION_COOKIE);

// Rejects state-changing requests that did not come from our own pages.
export function requireSameOrigin(req, res, next) {
  try {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const origin = req.headers.origin;
      const expected = new URL(process.env.PUBLIC_BASE_URL ?? '[localhost](http://localhost:3001)').origin;
      check(!origin || origin === expected, 403, 'Cross-site request rejected');
      check(req.headers['x-requested-with'] === 'driver-app', 403, 'Missing request header');
    }
    next();
  } catch (error) { next(error); }
}

export function driverSession(pool) {
  return async (req, res, next) => {
    try {
      const session = await readSession(pool, readSessionCookie(req));
      check(session, 401, 'Please open your login link again');
      req.driver = session;
      next();
    } catch (error) { next(error); }
  };
}
