// Opt-in, isolated browser-test API. Never connect this fixture to production.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import pg from 'pg';
import pool from '../src/config/db.js';
import { createApp } from '../server.js';
import { hashToken } from '../src/auth.js';

assert.ok(process.argv.includes('--isolated-browser-tests'), 'Explicit --isolated-browser-tests flag required');
assert.notEqual(process.env.NODE_ENV, 'production');
assert.ok(['127.0.0.1', 'localhost', '::1'].includes(process.env.DB_HOST));
const revokeSchema = process.argv.find(value => value.startsWith('--revoke-schema='))?.slice('--revoke-schema='.length);
if (revokeSchema) {
  assert.match(revokeSchema, /^df_browser_\d+_[a-f0-9]{8}$/, 'Only an isolated browser schema can be cleaned up');
  try {
    const result = await pool.query(`UPDATE ${revokeSchema}.api_access_tokens SET revoked_at=NOW() WHERE revoked_at IS NULL`);
    console.log(`Revoked ${result.rowCount} isolated fixture credentials. No schema/data deleted.`);
  } finally { await pool.end(); }
  process.exit(0);
}
const schema = `df_browser_${Date.now()}_${randomBytes(4).toString('hex')}`;
let db, server, stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  if (server) await new Promise(resolve => server.close(resolve));
  if (db) {
    await db.query('UPDATE api_access_tokens SET revoked_at=NOW() WHERE revoked_at IS NULL');
    await db.end();
  }
  await pool.end();
  console.log('Browser fixture stopped; isolated test schema retained, fixture tokens revoked.');
  process.exit(process.exitCode ?? 0);
}
try {
  await pool.query(`CREATE SCHEMA ${schema}`);
  db = new pg.Pool({...pool.options, password: pool.options.password, options: `-c search_path=${schema} -c statement_timeout=15000 -c lock_timeout=5000`});
  const directory = new URL('../../database/migrations/', import.meta.url);
  for (const file of (await readdir(directory)).filter(f => /^\d{3}_.+\.sql$/.test(f)).sort()) await db.query(await readFile(new URL(file, directory), 'utf8'));
  await db.query(await readFile(new URL('../../database/seeds/001_demo_approval_workflows.sql', import.meta.url), 'utf8'));
  // Synthetic, short-lived credentials only for this loopback fixture:
  // SALES=1, LOGISTICS=2, MANAGEMENT=3, ADMIN=4, PROCUREMENT=5, PRODUCT=6,
  // DRIVER=7; repeat the digit 64 times. No real user's token is used.
  const users = {};
  const roles = ['SALES', 'LOGISTICS', 'MANAGEMENT', 'ADMIN', 'PROCUREMENT', 'PRODUCT', 'DRIVER'];
  for (let i = 0; i < roles.length; i++) {
    const role = roles[i];
    const user = (await db.query('INSERT INTO app_users(full_name,email,role) VALUES($1,$2,$3) RETURNING id', [`UAT ${role[0] + role.slice(1).toLowerCase()}`, `${role.toLowerCase()}@browser.test.invalid`, role])).rows[0];
    users[role] = user.id;
    await db.query("INSERT INTO api_access_tokens(user_id,token_hash,expires_at) VALUES($1,$2,NOW()+INTERVAL '1 hour')", [user.id, hashToken(String(i + 1).repeat(64))]);
  }
  await db.query("INSERT INTO delivery_pricing(delivery_type,base_cost_rm,per_kg_rm,updated_by) VALUES('NORMAL',300,0,$1),('PROJECT',300,0,$1)", [users.MANAGEMENT]);
  await db.query("INSERT INTO vehicles(plate_number,vehicle_type,max_load_kg) VALUES('BROWSER-VAN-001','VAN',1000)");
  server = createApp(db).listen(3101, '127.0.0.1');
  await new Promise((resolve, reject) => {server.once('listening', resolve); server.once('error', reject)});
  console.log(`Browser fixture ready at http://127.0.0.1:3101; schema ${schema}`);
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', value => {if (value.trim() === 'stop') void stop()});
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => void stop());
} catch (error) {
  console.error('Browser fixture failed:', error.code ?? error.message);
  process.exitCode = 1;
  await stop();
}
