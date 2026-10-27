// Explicit operator-run UAT against the existing LOCAL demo, never production.
// Run from backend/: node scripts/runLocalUat.js --confirm-local-demo
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import pool from '../src/config/db.js';
import { hashToken } from '../src/auth.js';

assert.ok(process.argv.includes('--confirm-local-demo'), 'Explicit --confirm-local-demo flag required');
assert.notEqual(process.env.NODE_ENV, 'production', 'Local demo only');
assert.ok(['127.0.0.1', 'localhost', '::1'].includes(process.env.DB_HOST), 'Database must be local');
const root = 'http://127.0.0.1:3001/api';
const report = {started_at: new Date().toISOString(), timezone: 'Asia/Kuala_Lumpur',
  scope: 'Assisted API UAT; no frontend or client acceptance sign-off', checks: [], artifacts: {}};
const tokens = {}, users = {}, issuedHashes = [];
const output = new URL('../../docs/uat-evidence/local-api-latest.json', import.meta.url);

async function check(name, work) {
  try { const evidence = await work(); report.checks.push({name, status: 'PASS', evidence}); console.log(`PASS ${name}`); return evidence; }
  catch (error) { report.checks.push({name, status: 'FAIL', error: error.message}); throw error; }
}
async function call(role, method, path, body, expected) {
  const response = await fetch(root + path, {method,
    headers: {'Content-Type': 'application/json', ...(role ? {Authorization: `Bearer ${tokens[role]}`} : {})},
    body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15000)});
  const json = await response.json();
  assert.equal(response.status, expected, `${method} ${path}: expected ${expected}, received ${response.status}; ${json.error ?? 'unexpected status'}`);
  return json;
}

try {
  await mkdir(new URL('./', output), {recursive: true});
  await check('Running local API and database health', async () => {
    assert.equal((await call(null, 'GET', '/health', undefined, 200)).status, 'ok');
    assert.equal((await call(null, 'GET', '/db-health', undefined, 200)).database, 'connected');
    assert.equal((await pool.query('SELECT current_schema() AS schema')).rows[0].schema, 'public');
    return {api: root, schema: 'public'};
  });
  await check('Authenticate existing Sales, Logistics and Management demo accounts', async () => {
    for (const [role, email] of Object.entries({SALES: 'sales@example.test', LOGISTICS: 'logistics@example.test', MANAGEMENT: 'manager@example.test'})) {
      const user = (await pool.query('SELECT id,email,role,is_active FROM app_users WHERE email=$1', [email])).rows[0];
      assert.ok(user?.is_active && user.role === role, `Expected active ${role} demo account`);
      users[role] = user;
      tokens[role] = randomBytes(32).toString('hex');
      const hashed = hashToken(tokens[role]);
      await pool.query("INSERT INTO api_access_tokens(user_id,token_hash,expires_at) VALUES($1,$2,NOW()+INTERVAL '15 minutes')", [user.id, hashed]);
      issuedHashes.push(hashed);
      const identity = await call(role, 'GET', '/me', undefined, 200);
      assert.equal(identity.id, user.id); assert.equal(identity.role, role);
    }
    return Object.fromEntries(Object.entries(users).map(([role, user]) => [role, user.id]));
  });
  const original = await call('SALES', 'GET', '/requests/1', undefined, 200);
  assert.equal(original.request.customer_name, 'UAT Demo Customer', 'Refuse to operate on a non-demo request');
  assert.equal(original.request.requirements, 'UAT only - no actual delivery');
  assert.equal(original.request.requested_date, '2026-10-14');
  assert.equal(original.request.requested_by, users.SALES.id);
  const originalHistory = JSON.stringify(original.history);
  await check('Existing request #1 has trusted RM300 cost and completed sequential approvals', async () => {
    assert.equal(original.request.estimated_cost_rm, '300.00');
    assert.equal(original.request.status, 'APPROVED');
    assert.equal(original.approval_instance.status, 'APPROVED');
    assert.deepEqual(original.steps.map(s => [s.approver_role, s.status]), [['LOGISTICS', 'APPROVED'], ['MANAGEMENT', 'APPROVED']]);
    assert.deepEqual(original.history.map(h => [h.decided_by, h.decision]), [[users.LOGISTICS.id, 'APPROVED'], [users.MANAGEMENT.id, 'APPROVED']]);
    report.artifacts.original_request_id = original.request.id;
    return {request_id: original.request.id, history: original.history.map(({decided_by, decision, decided_at}) => ({decided_by, decision, decided_at}))};
  });
  const vehicles = await call('LOGISTICS', 'GET', '/vehicles', undefined, 200);
  const vehicle = vehicles.find(v => v.plate_number === 'UAT-VAN-001');
  assert.ok(vehicle?.is_active && Number(vehicle.max_load_kg) >= 10, 'Expected active UAT vehicle');
  report.artifacts.vehicle_id = vehicle.id;
  const schedule = {vehicle_id: vehicle.id, scheduled_start: '2026-10-14T09:00:00+08:00', scheduled_end: '2026-10-14T17:00:00+08:00'};
  await check('Sales cannot schedule a request', async () => {
    await call('SALES', 'POST', '/requests/1/schedule', schedule, 403); return {http_status: 403};
  });
  await check('Logistics schedules approved Project request #1 on its UAT vehicle', async () => {
    const existing = original.schedules.filter(s => s.status !== 'CANCELLED');
    let saved;
    if (existing.length) { assert.equal(existing.length, 1); saved = existing[0]; }
    else saved = await call('LOGISTICS', 'POST', '/requests/1/schedule', schedule, 201);
    assert.equal(saved.vehicle_id, vehicle.id);
    assert.equal(saved.status, 'PLANNED');
    assert.equal(new Date(saved.scheduled_start).toISOString(), '2026-10-14T01:00:00.000Z');
    assert.equal(new Date(saved.scheduled_end).toISOString(), '2026-10-14T09:00:00.000Z');
    assert.equal(saved.scheduled_by, users.LOGISTICS.id);
    report.artifacts.schedule_id = saved.id;
    return {schedule_id: saved.id, reused_existing: existing.length > 0, malaysia_interval: '2026-10-14 09:00-17:00 +08:00', status: saved.status};
  });
  await check('Duplicate scheduling is blocked', async () => {
    await call('LOGISTICS', 'POST', '/requests/1/schedule', schedule, 409); return {http_status: 409};
  });
  await check('Unauthenticated reads and Sales configuration access are blocked', async () => {
    await call(null, 'GET', '/requests/1', undefined, 401);
    await call('SALES', 'GET', '/config/workflows', undefined, 403);
    return {unauthenticated: 401, unauthorized_configuration: 403};
  });
  const input = {so_number:'UAT-SO-001',customer_contact_phone:'+60000000000',customer_name: 'UAT Conflict Probe', delivery_address: 'Kuala Lumpur - UAT test address', delivery_type: 'PROJECT',
    requested_date: '2026-10-14', shipment_weight_kg: 10, requirements: 'UAT only - no actual delivery'};
  await check('Sales cannot supply an authoritative approval cost', async () => {
    await call('SALES', 'POST', '/requests', {...input, estimated_cost_rm: 0}, 400); return {http_status: 400};
  });
  const probe = (await call('SALES', 'POST', '/requests', input, 201)).request;
  report.artifacts.conflict_probe_request_id = probe.id;
  await check('New test request rejects Management approval before Logistics', async () => {
    const view = await call('LOGISTICS', 'GET', `/requests/${probe.id}`, undefined, 200);
    assert.deepEqual(view.steps.map(s => [s.approver_role, s.status]), [['LOGISTICS', 'READY'], ['MANAGEMENT', 'WAITING']]);
    await call('MANAGEMENT', 'POST', `/requests/${probe.id}/approvals/${view.steps[1].id}`, {decision: 'APPROVED'}, 409);
    return {request_id: probe.id, http_status: 409};
  });
  await check('New test request completes Logistics then Management approvals through the running API', async () => {
    let review=await call('LOGISTICS','GET',`/requests/${probe.id}`,undefined,200);
    await call('LOGISTICS','PUT',`/requests/${probe.id}/priority`,{priority:'NORMAL',urgency:'NORMAL',approval_instance_id:review.approval_instance.id,reason:'Assisted UAT review'},200);
    review=await call('LOGISTICS','GET',`/requests/${probe.id}`,undefined,200);
    await call('LOGISTICS','PUT',`/requests/${probe.id}/packaging`,{packages:[{unit:'BX',quantity:1,gross_weight_kg:10}],expected_packages:review.request.packages,approval_instance_id:review.approval_instance.id},200);
    for (const role of ['LOGISTICS', 'MANAGEMENT']) {
      const view = await call(role, 'GET', `/requests/${probe.id}`, undefined, 200);
      const step = view.steps.find(s => s.status === 'READY' && s.approver_role === role);
      assert.ok(step, `No ready ${role} step`);
      await call(role, 'POST', `/requests/${probe.id}/approvals/${step.id}`, {decision: 'APPROVED', remarks: 'Assisted UAT only: scheduling conflict probe'}, 200);
    }
    const view = await call('LOGISTICS', 'GET', `/requests/${probe.id}`, undefined, 200);
    assert.equal(view.request.status, 'APPROVED'); assert.equal(view.history.length, 2);
    return {request_id: probe.id, status: view.request.status, decision_count: view.history.length};
  });
  await check('A different approved request cannot overlap vehicle #1; no failed schedule persists', async () => {
    await call('LOGISTICS', 'POST', `/requests/${probe.id}/schedule`, {...schedule,
      scheduled_start: '2026-10-14T12:00:00+08:00', scheduled_end: '2026-10-14T13:00:00+08:00'}, 409);
    const view = await call('LOGISTICS', 'GET', `/requests/${probe.id}`, undefined, 200);
    assert.equal(view.schedules.length, 0);
    return {request_id: probe.id, http_status: 409, persisted_schedules: 0};
  });
  await check('Original request preserves both approval records and exactly one schedule', async () => {
    const final = await call('SALES', 'GET', '/requests/1', undefined, 200);
    assert.equal(JSON.stringify(final.history), originalHistory);
    assert.equal(final.request.status, 'APPROVED');
    assert.equal(final.schedules.filter(s => s.status !== 'CANCELLED').length, 1);
    return {request_id: '1', decision_count: final.history.length, active_schedules: 1};
  });
} catch (error) {
  report.error = error.message; process.exitCode = 1; console.error('Local UAT stopped:', error.message);
} finally {
  try {
    if (issuedHashes.length) await check('Revoke only this run’s temporary credentials', async () => {
      const revoked = await pool.query('UPDATE api_access_tokens SET revoked_at=NOW() WHERE token_hash=ANY($1::text[]) RETURNING id', [issuedHashes]);
      assert.equal(revoked.rowCount, issuedHashes.length);
      for (const role of Object.keys(tokens)) await call(role, 'GET', '/me', undefined, 401);
      return {revoked_count: revoked.rowCount, previous_user_tokens_unchanged: true};
    });
  } catch (error) { report.cleanup_error = error.message; process.exitCode = 1; }
  report.completed_at = new Date().toISOString();
  report.status = process.exitCode ? 'FAIL' : 'PASS';
  await mkdir(new URL('./', output), {recursive: true});
  await writeFile(output, JSON.stringify(report, null, 2) + '\n');
  await pool.end();
  console.log(`Local UAT ${report.status}; evidence: docs/uat-evidence/local-api-latest.json`);
}
