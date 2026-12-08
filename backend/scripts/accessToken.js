// Trusted operator CLI only. Never expose provisioning as an unauthenticated API.
import { randomBytes } from 'node:crypto';
import pool from '../src/config/db.js';
import { hashToken } from '../src/auth.js';
import { transaction } from '../src/services/deliveries.js';
import { check } from '../src/errors.js';

try {
  const [command, email, role, ...name] = process.argv.slice(2);
  check(['create-user', 'issue', 'revoke'].includes(command) && typeof email === 'string' && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) && email.length <= 255, 400, 'Usage: accessToken.js create-user email ROLE Full Name | issue email | revoke email');
  if (command === 'create-user') {
    check(['SALES','PROCUREMENT','PRODUCT','LOGISTICS','MANAGEMENT','ADMIN','DRIVER'].includes(role) && name.join(' ').length > 0 && name.join(' ').length <= 150, 400, 'Valid role and full name required');
    await pool.query('INSERT INTO app_users(email,role,full_name) VALUES ($1,$2,$3)', [email.toLowerCase(), role, name.join(' ')]);
    console.log('User created. Issue a token separately.');
  } else if (command === 'revoke') {
    await pool.query('UPDATE api_access_tokens SET revoked_at=NOW() WHERE user_id=(SELECT id FROM app_users WHERE email=$1)', [email.toLowerCase()]);
    console.log('All tokens revoked for this email.');
  } else {
    const token = randomBytes(32).toString('hex');
    const expiry = await transaction(pool, async db => {
      const user = (await db.query('SELECT * FROM app_users WHERE email=$1 AND is_active=TRUE FOR SHARE', [email.toLowerCase()])).rows[0];
      check(user, 400, 'Active user not found');
      return (await db.query("INSERT INTO api_access_tokens(user_id,token_hash,expires_at) VALUES ($1,$2,NOW()+INTERVAL '8 hours') RETURNING expires_at", [user.id, hashToken(token)])).rows[0].expires_at;
    });
    console.log(`Expires: ${expiry.toISOString()}\nBearer token (shown once; keep private): ${token}`);
  }
} catch (error) { console.error(error.message); process.exitCode = 1; }
finally { await pool.end(); }
