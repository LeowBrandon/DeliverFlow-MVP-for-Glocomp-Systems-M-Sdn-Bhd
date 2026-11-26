process.env.POD_DELIVERY_LINKS = 'true';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import pg from 'pg';
import pool from '../src/config/db.js';
import { createApp } from '../server.js';
import { hashToken } from '../src/auth.js';
import { resolveLink } from '../src/services/podLinks.js';
import { importBusinessResources } from '../src/services/businessImport.js';
import { driverContactStore } from '../src/services/driverContacts.js';

// Each invocation creates its own namespace. Never drop or clear the user's data.
test('PostgreSQL + HTTP critical workflows in an isolated schema', {timeout: 120000}, async t => {
  const schema = `df_test_${Date.now()}_${randomBytes(4).toString('hex')}`;
  let db, server;
  try {
    await pool.query(`CREATE SCHEMA ${schema}`);
    console.log(`Test schema retained for inspection: ${schema}`);
    // pg deliberately makes password non-enumerable; carry it explicitly without logging it.
    db = new pg.Pool({...pool.options, password: pool.options.password, options: `-c search_path=${schema} -c statement_timeout=10000 -c lock_timeout=5000`, max: 10});
    const migrations = new URL('../../database/migrations/', import.meta.url);
    for (const file of (await readdir(migrations)).filter(f => /^00[1-4]_/.test(f)).sort()) await db.query(await readFile(new URL(file, migrations), 'utf8'));
    const env = {...process.env, PGOPTIONS: `-c search_path=${schema}`};
    execFileSync(process.execPath, ['scripts/migrate.js', '--baseline-existing'], {env, stdio: 'pipe'});
    execFileSync(process.execPath, ['scripts/migrate.js'], {env, stdio: 'pipe'});
    assert.equal(Number((await db.query('SELECT count(*) FROM schema_migrations')).rows[0].count), (await readdir(migrations)).filter(f => /^\d{3}_.+\.sql$/.test(f)).length);
    const applied = (await db.query('SELECT filename FROM schema_migrations ORDER BY filename')).rows.map(r => r.filename);
    const onDisk = (await readdir(migrations)).filter(f => f.endsWith('.sql')).sort();
    assert.deepEqual(applied, onDisk, 'applied migrations differ from files on disk');
    await db.query(await readFile(new URL('../../database/seeds/001_demo_approval_workflows.sql', import.meta.url), 'utf8'));
    const users = {}, tokens = {};
    for (const role of ['SALES', 'PROCUREMENT', 'PRODUCT', 'LOGISTICS', 'MANAGEMENT', 'ADMIN', 'DRIVER']) {
      users[role] = (await db.query('INSERT INTO app_users(full_name,email,role) VALUES ($1,$2,$3) RETURNING *', [role, `${role.toLowerCase()}@test.invalid`, role])).rows[0];
      tokens[role] = randomBytes(32).toString('hex');
      await db.query("INSERT INTO api_access_tokens(user_id,token_hash,expires_at) VALUES ($1,$2,NOW()+INTERVAL '1 hour')", [users[role].id, hashToken(tokens[role])]);
    }
    server = createApp(db).listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    const url = `http://127.0.0.1:${server.address().port}/api`;
    async function call(role, method, path, body, expected) {
      const response = await fetch(url + path, {method, headers: {'Content-Type': 'application/json', ...(role ? {Authorization: `Bearer ${tokens[role]}`} : {})}, body: body === undefined ? undefined : JSON.stringify(body)});
      const json = await response.json();
      if (expected) assert.equal(response.status, expected, `${method} ${path}: ${JSON.stringify(json)}`);
      return {status: response.status, data: json};
    }
        async function driverLogin(driverId) {
                 await db.query(`INSERT INTO driver_contacts(driver_id,phone_e164,updated_by) VALUES ($1,'+60123456789',$1)
        ON CONFLICT(driver_id) DO UPDATE SET phone_e164=EXCLUDED.phone_e164`, [driverId]);
      const link = (await call('LOGISTICS', 'POST', `/drivers/${driverId}/login-link`, undefined, 201)).data;
      const secret = link.url.split('/').pop();
      const response = await fetch(`${url.replace(/\/api$/, '')}/api/driver-login/${secret}`, {redirect: 'manual'});
      const raw = response.headers.getSetCookie?.()[0] ?? response.headers.get('set-cookie');
      assert.ok(raw, 'login link did not set a session cookie');
      return raw.split(';')[0]; // "driver_session=<token>"
    }
    // A driver call carries the cookie plus the CSRF header driver POSTs need.
    async function callDriver(cookie, method, path, body, expected) {
      const response = await fetch(url + path, {method, headers: {
        'Content-Type': 'application/json',
        'X-Requested-With': 'driver-app',
        Cookie: cookie,
      }, body: body === undefined ? undefined : JSON.stringify(body)});
      const json = await response.json();
      if (expected) assert.equal(response.status, expected, `${method} ${path}: ${JSON.stringify(json)}`);
      return {status: response.status, data: json};
    }

    const input = {customer_name: 'UAT', delivery_address: 'Kuala Lumpur', delivery_type: 'NORMAL', requested_date: '2026-11-01', preferred_run: 'MORNING', shipment_weight_kg: 10};
    const create = async (role = 'SALES', patch = {}) => (await call(role, 'POST', '/requests', {...input, ...patch}, 201)).data.request;
    const get = async (request, role = 'LOGISTICS') => (await call(role, 'GET', `/requests/${request.id}`, undefined, 200)).data;
    const approve = async request => {
      for (let i = 0; i < 10; i++) {
        const view = await get(request);
        const ready = view.steps.find(s => s.status === 'READY');
        if (!ready) {assert.equal(view.request.status, 'APPROVED'); return;}
        await call(ready.approver_role, 'POST', `/requests/${request.id}/approvals/${ready.id}`, {decision: 'APPROVED'}, 200);
      }
      assert.fail('Approval did not terminate');
    };
    await t.test('authentication, expiration, revocation and server-side roles', async () => {
      await call(null, 'GET', '/requests', undefined, 401);
      await call('DRIVER', 'POST', '/requests', input, 403);
      await call('SALES', 'GET', '/config/workflows', undefined, 403);
      await call('LOGISTICS', 'PUT', '/config/pricing/NORMAL', {base_cost_rm: 300, per_kg_rm: 0}, 403);
      for (const patch of ["expires_at=NOW()-INTERVAL '1 second'", 'revoked_at=NOW()']) {
        await db.query(`UPDATE api_access_tokens SET ${patch} WHERE user_id=$1`, [users.DRIVER.id]);
        await call('DRIVER', 'GET', '/me', undefined, 401);
        await db.query("UPDATE api_access_tokens SET expires_at=NOW()+INTERVAL '1 hour',revoked_at=NULL WHERE user_id=$1", [users.DRIVER.id]);
      }
      await db.query('UPDATE app_users SET is_active=FALSE WHERE id=$1', [users.DRIVER.id]);
      await call('DRIVER', 'GET', '/me', undefined, 401);
      await db.query('UPDATE app_users SET is_active=TRUE WHERE id=$1', [users.DRIVER.id]);
    });
    await t.test('resource managers add audited drivers; unauthorized roles, invalid inputs and privilege injection fail', async () => {
      const body={full_name:'  New Driver  ',email:'  New.Driver@Example.test  ',phone_number:'012-3456789'};
      await call(null,'POST','/config/drivers',body,401);
      for(const role of ['SALES','PROCUREMENT','PRODUCT','DRIVER']) await call(role,'POST','/config/drivers',body,403);
      for(const patch of [{role:'ADMIN'},{is_active:false},{requested_by:users.ADMIN.id},{password:'secret'},{full_name:' '},{email:'invalid'},{email:'a@b.test\nextra'},{phone_number:null},{phone_number:''},{phone_number:'123'},{phone_number:'+60notaphone'},{phone_number:'++60123456789'}]) {
        await call('MANAGEMENT','POST','/config/drivers',{...body,...patch},400);
      }
      const before=Number((await db.query('SELECT count(*) FROM api_access_tokens')).rows[0].count);
      const driver=(await call('MANAGEMENT','POST','/config/drivers',body,201)).data;
      assert.equal(driver.full_name,'New Driver');assert.equal(driver.email,'new.driver@example.test');
      assert.equal(driver.role,'DRIVER');assert.equal(driver.is_active,true);assert.equal(driver.phone_number,'+60123456789');
      assert.equal(Number((await db.query('SELECT count(*) FROM api_access_tokens')).rows[0].count),before);
      const listed=(await call('LOGISTICS','GET','/drivers',undefined,200)).data;
      assert.equal(listed.find(d=>d.id===driver.id).phone_number,'+60123456789');
      assert.equal(listed.find(d=>d.id===users.DRIVER.id).phone_number,null);
      const contactStore=await driverContactStore(db);
      assert.equal((await db.query(`SELECT updated_by FROM ${contactStore.table} WHERE ${contactStore.driver}=$1`,[driver.id])).rows[0].updated_by,users.MANAGEMENT.id);
      await call('ADMIN','POST','/config/drivers',{...body,email:'NEW.DRIVER@EXAMPLE.TEST'},409);
      await call('ADMIN','POST','/config/drivers',{full_name:'Duplicate Staff',email:users.SALES.email,phone_number:'+60123456789'},409);
      const adminDriver=(await call('ADMIN','POST','/config/drivers',{full_name:'Admin Added Driver',email:'admin-driver@example.test',phone_number:'+65 8123 4567'},201)).data;
      assert.equal(adminDriver.role,'DRIVER');assert.equal(adminDriver.phone_number,'+6581234567');
      const records=(await db.query("SELECT * FROM configuration_audit_records WHERE entity_type='driver' ORDER BY id")).rows;
      assert.equal(records.length,2);assert.equal(records[0].actor_id,users.MANAGEMENT.id);
      assert.equal(records[1].actor_id,users.ADMIN.id);assert.equal(records[0].before_value,null);
      assert.equal(records[0].after_value.email,'new.driver@example.test');assert.equal(records[0].after_value.phone_number,'+60123456789');
      const concurrent=await Promise.all(['ADMIN','MANAGEMENT'].map(role=>call(role,'POST','/config/drivers',{full_name:'Concurrent Driver',email:'concurrent-driver@example.test',phone_number:'+60123456789'})));
      assert.deepEqual(concurrent.map(r=>r.status).sort(),[201,409]);
    });
    await t.test('missing trusted pricing fails closed without partial inserts', async () => {
      await call('SALES', 'POST', '/requests', input, 422);
      assert.equal((await db.query('SELECT count(*) FROM delivery_requests')).rows[0].count, '0');
      for (const type of ['NORMAL', 'PROJECT']) await call('MANAGEMENT', 'PUT', `/config/pricing/${type}`, {base_cost_rm: 300, per_kg_rm: 0}, 200);
    });
    await t.test('all requester teams; server cost; ownership; forged fields rejected', async () => {
      for (const role of ['SALES', 'PROCUREMENT', 'PRODUCT']) {
        const request = await create(role);
        assert.equal(request.requested_by, users[role].id);
        assert.equal(request.estimated_cost_rm, '300.00');
        assert.equal((await get(request, role)).steps.length, 1);
        await call(role === 'SALES' ? 'PRODUCT' : 'SALES', 'GET', `/requests/${request.id}`, undefined, 404);
      }
      for (const patch of [{role: 'ADMIN'}, {estimated_cost_rm: 1}, {requested_by: users.ADMIN.id}, {status: 'APPROVED'}]) await call('SALES', 'POST', '/requests', {...input, ...patch}, 400);
      const own = (await call('SALES', 'GET', '/requests', undefined, 200)).data.requests;
      assert.ok(own.every(r => r.requested_by === users.SALES.id));
    });
    await t.test('U04 malformed normal requests reject missing runs, invalid dates and nonpositive weights without inserts', async () => {
      const before = (await db.query('SELECT count(*) FROM delivery_requests')).rows[0].count;
      for (const patch of [{preferred_run: null}, {requested_date: '2026-02-30'}, {shipment_weight_kg: 0}, {shipment_weight_kg: -1}]) {
        await call('SALES', 'POST', '/requests', {...input, ...patch}, 400);
      }
      assert.equal((await db.query('SELECT count(*) FROM delivery_requests')).rows[0].count, before);
    });
    await t.test('sequential approvals, wrong roles, snapshot changes and immutable decision history', async () => {
      const request = await create('SALES', {delivery_type: 'PROJECT', preferred_run: null});
      const original = await get(request);
      const [first, second] = original.steps;
      await call('MANAGEMENT', 'POST', `/requests/${request.id}/approvals/${second.id}`, {decision: 'APPROVED'}, 409);
      await call('ADMIN', 'POST', `/requests/${request.id}/approvals/${first.id}`, {decision: 'APPROVED'}, 403);
      const config = (await call('MANAGEMENT', 'GET', '/config/workflows', undefined, 200)).data.find(w => w.name === 'Demo Project Delivery');
      await call('MANAGEMENT', 'PUT', `/config/workflows/${config.id}`, {...configBody(config), is_active: false, steps: [{step_order: 1, approver_role: 'ADMIN', is_required: true}]}, 200);
      assert.deepEqual((await get(request)).steps, original.steps);
      await call('LOGISTICS', 'POST', `/requests/${request.id}/approvals/${first.id}`, {decision: 'APPROVED', remarks: 'Reviewed'}, 200);
      await call('LOGISTICS', 'POST', `/requests/${request.id}/approvals/${first.id}`, {decision: 'APPROVED'}, 409);
      assert.equal((await get(request)).request.status, 'PENDING');
      await call('MANAGEMENT', 'POST', `/requests/${request.id}/approvals/${second.id}`, {decision: 'APPROVED'}, 200);
      const view = await get(request);
      assert.equal(view.request.status, 'APPROVED');
      assert.equal(view.history.length, 2);
      assert.equal(view.history[0].decided_by, users.LOGISTICS.id);
      await call('SALES', 'POST', '/requests', {...input, delivery_type: 'PROJECT'}, 422);
      await call('MANAGEMENT', 'PUT', `/config/workflows/${config.id}`, {...configBody(config), steps: [{step_order: 1, approver_role: 'ADMIN', is_required: true}]}, 200);
      const later = await create('SALES', {delivery_type: 'PROJECT'});
      assert.deepEqual((await get(later)).steps.map(s => s.approver_role), ['ADMIN']);
      assert.deepEqual((await get(request)).steps.map(s => s.approver_role), ['LOGISTICS', 'MANAGEMENT']);
      await call('MANAGEMENT', 'PUT', `/config/workflows/${config.id}`, configBody(config), 200);
    });
    await t.test('rejection stops workflow and requires remarks', async () => {
      const request = await create('PRODUCT', {delivery_type: 'PROJECT'});
      const step = (await get(request)).steps[0];
      await call('LOGISTICS', 'POST', `/requests/${request.id}/approvals/${step.id}`, {decision: 'REJECTED'}, 400);
      await call('LOGISTICS', 'POST', `/requests/${request.id}/approvals/${step.id}`, {decision: 'REJECTED', remarks: 'Insufficient information'}, 200);
      const view = await get(request);
      assert.equal(view.request.status, 'REJECTED');
      assert.equal(view.steps[1].status, 'SKIPPED');
      assert.equal(view.history.length, 1);
      await call('LOGISTICS', 'POST', `/requests/${request.id}/schedule`, {}, 409);
      await call('MANAGEMENT', 'POST', `/requests/${request.id}/approvals/${view.steps[1].id}`, {decision: 'APPROVED'}, 409);
      assert.equal((await get(request)).history.length, 1);
    });
    await t.test('concurrent duplicate approval accepts exactly one decision', async () => {
      const request = await create();
      const step = (await get(request)).steps[0];
      const results = await Promise.all([1, 2].map(() => call('LOGISTICS', 'POST', `/requests/${request.id}/approvals/${step.id}`, {decision: 'APPROVED'})));
      assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
      assert.equal((await get(request)).history.length, 1);
    });
    await t.test('role changes do not allow the requester to approve their own request', async () => {
      const request = await create();
      const step = (await get(request)).steps[0];
      await db.query("UPDATE app_users SET role='LOGISTICS' WHERE id=$1", [users.SALES.id]);
      try {
        await call('SALES', 'POST', `/requests/${request.id}/approvals/${step.id}`, {decision: 'APPROVED'}, 403);
        assert.equal((await get(request)).history.length, 0);
      } finally { await db.query("UPDATE app_users SET role='SALES' WHERE id=$1", [users.SALES.id]); }
    });
    await t.test('failure after request and instance insertion rolls back all tables', async () => {
      // Test-only fault injection, confined to this invocation's schema.
      await db.query(`CREATE FUNCTION fail_test_step() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF EXISTS (SELECT 1 FROM delivery_approval_instances i JOIN delivery_requests r ON r.id=i.delivery_request_id
            WHERE i.id=NEW.approval_instance_id AND r.customer_name='ROLLBACK-FAULT') THEN
            RAISE EXCEPTION 'Intentional integration fault';
          END IF;
          RETURN NEW;
        END $$`);
      await db.query('CREATE TRIGGER inject_test_fault BEFORE INSERT ON delivery_approval_instance_steps FOR EACH ROW EXECUTE FUNCTION fail_test_step()');
      const before = (await db.query('SELECT (SELECT count(*) FROM delivery_requests) AS requests,(SELECT count(*) FROM delivery_approval_instances) AS instances,(SELECT count(*) FROM delivery_approval_instance_steps) AS steps')).rows[0];
      await call('SALES', 'POST', '/requests', {...input, customer_name: 'ROLLBACK-FAULT'}, 500);
      const after = (await db.query('SELECT (SELECT count(*) FROM delivery_requests) AS requests,(SELECT count(*) FROM delivery_approval_instances) AS instances,(SELECT count(*) FROM delivery_approval_instance_steps) AS steps')).rows[0];
      assert.deepEqual(after, before);
    });
    await t.test('server pricing chooses high-cost workflow and decimal arithmetic', async () => {
      await call('ADMIN', 'PUT', '/config/pricing/NORMAL', {base_cost_rm: 499.89, per_kg_rm: 0.01}, 200);
      const below = await create();
      assert.equal(below.estimated_cost_rm, '499.99');
      assert.equal((await get(below)).steps.length, 1);
      await call('ADMIN', 'PUT', '/config/pricing/NORMAL', {base_cost_rm: 499.90, per_kg_rm: 0.01}, 200);
      const request = await create();
      assert.equal(request.estimated_cost_rm, '500.00');
      assert.equal((await get(request)).steps.length, 2);
      await call('ADMIN', 'PUT', '/config/pricing/NORMAL', {base_cost_rm: 300, per_kg_rm: 0}, 200);
    });
    await t.test('policy configuration validates operators; rejects and requires fields; disable takes effect', async () => {
      await call('MANAGEMENT', 'POST', '/config/policies', {rule_name: 'Invalid', conditions: {script: 'x'}, actions: {type: 'REJECT', message: 'No'}, priority: 1, is_active: true}, 400);
      const config = {rule_name: 'Urgent phone', conditions: {all: [{field: 'urgency', op: 'eq', value: 'URGENT'}]}, actions: {type: 'REQUIRE', fields: ['customer_contact_phone'], message: 'Phone required'}, priority: 1, is_active: true};
      const saved = (await call('MANAGEMENT', 'POST', '/config/policies', config, 201)).data;
      const before = (await db.query('SELECT count(*) FROM delivery_requests')).rows[0].count;
      await call('SALES', 'POST', '/requests', {...input, urgency: 'URGENT'}, 422);
      assert.equal((await db.query('SELECT count(*) FROM delivery_requests')).rows[0].count, before);
      await create('SALES', {urgency: 'URGENT', customer_contact_phone: '0123456789'});
      await call('ADMIN', 'PUT', `/config/policies/${saved.id}`, {...config, actions: {type: 'REJECT', message: 'Urgent paused'}}, 200);
      await call('SALES', 'POST', '/requests', {...input, urgency: 'URGENT'}, 422);
      await call('ADMIN', 'PUT', `/config/policies/${saved.id}`, {...config, is_active: false}, 200);
      await create('SALES', {urgency: 'URGENT'});
      assert.ok((await call('ADMIN', 'GET', '/config/audit', undefined, 200)).data.length >= 8);
    });
    await t.test('U14 U16 maximum-weight policy enforces its boundary and records configuration actor/before/after', async () => {
      const cfg = {rule_name: 'UAT weight limit', conditions: {all: [{field: 'shipment_weight_kg', op: 'gt', value: 100}]},
        actions: {type: 'REJECT', message: 'UAT maximum weight exceeded'}, priority: 0, is_active: true};
      const saved = (await call('MANAGEMENT', 'POST', '/config/policies', cfg, 201)).data;
      await create('SALES', {shipment_weight_kg: 100});
      const before = (await db.query('SELECT count(*) FROM delivery_requests')).rows[0].count;
      const blocked = await call('SALES', 'POST', '/requests', {...input, shipment_weight_kg: 100.01}, 422);
      assert.equal(blocked.data.error, 'UAT maximum weight exceeded');
      assert.equal((await db.query('SELECT count(*) FROM delivery_requests')).rows[0].count, before);
      await call('ADMIN', 'PUT', `/config/policies/${saved.id}`, {...cfg, is_active: false}, 200);
      await create('SALES', {shipment_weight_kg: 100.01});
      const records = (await call('ADMIN', 'GET', '/config/audit', undefined, 200)).data.filter(r => r.entity_type === 'policies' && r.entity_id === saved.id);
      assert.equal(records.length, 2);
      assert.equal(records[0].actor_id, users.MANAGEMENT.id);
      assert.equal(records[0].before_value, null);
      assert.equal(records[1].actor_id, users.ADMIN.id);
      assert.equal(records[1].before_value.is_active, true);
      assert.equal(records[1].after_value.is_active, false);
      assert.ok(records.every(r => r.created_at));
    });
    await t.test('U13 U15 configuration writes reject unauthorized users, unknown operators and invalid actions', async () => {
      const cfg = {rule_name: 'Must not persist', conditions: {}, actions: {type: 'REJECT', message: 'UAT reject'}, priority: 1, is_active: true};
      const before = (await db.query('SELECT count(*) FROM business_policy_rules')).rows[0].count;
      await call('SALES', 'POST', '/config/policies', cfg, 403);
      await call('LOGISTICS', 'POST', '/config/policies', cfg, 403);
      await call('MANAGEMENT', 'POST', '/config/policies', {...cfg, conditions: {all: [{field: 'shipment_weight_kg', op: 'execute', value: 1}]}}, 400);
      await call('MANAGEMENT', 'POST', '/config/policies', {...cfg, actions: {type: 'EXECUTE', message: 'Invalid'}}, 400);
      assert.equal((await db.query('SELECT count(*) FROM business_policy_rules')).rows[0].count, before);
    });
    await t.test('same-priority conflict rolls back the entire submission', async () => {
      const cfg = {name: 'Conflict', conditions: {delivery_type: 'NORMAL', cost_lt: 500}, priority: 30, is_active: true, steps: [{step_order: 1, approver_role: 'LOGISTICS', is_required: true}]};
      const saved = (await call('ADMIN', 'POST', '/config/workflows', cfg, 201)).data;
      const before = (await db.query('SELECT count(*) FROM delivery_requests')).rows[0].count;
      await call('SALES', 'POST', '/requests', input, 422);
      assert.equal((await db.query('SELECT count(*) FROM delivery_requests')).rows[0].count, before);
      await call('ADMIN', 'PUT', `/config/workflows/${saved.id}`, {...cfg, is_active: false}, 200);
    });
    await t.test('parallel roles within a level; optional steps are skipped', async () => {
      const cfg = {name: 'Parallel test', conditions: {delivery_type: 'NORMAL'}, priority: 0, is_active: true, steps: [
        {step_order: 1, approver_role: 'LOGISTICS', is_required: true}, {step_order: 1, approver_role: 'MANAGEMENT', is_required: true},
        {step_order: 2, approver_role: 'ADMIN', is_required: false}, {step_order: 3, approver_role: 'ADMIN', is_required: true}]};
      const saved = (await call('ADMIN', 'POST', '/config/workflows', cfg, 201)).data;
      const request = await create();
      const steps = (await get(request)).steps;
      assert.deepEqual(steps.map(s => s.status), ['READY', 'READY', 'SKIPPED', 'WAITING']);
      await call('LOGISTICS', 'POST', `/requests/${request.id}/approvals/${steps[0].id}`, {decision: 'APPROVED'}, 200);
      assert.equal((await get(request)).steps[3].status, 'WAITING');
      await approve(request);
      await call('ADMIN', 'PUT', `/config/workflows/${saved.id}`, {...cfg, is_active: false}, 200);
    });
    await t.test('scheduling requires approval, capacity, valid departure and resource permissions', async () => {
      const v = (await call('MANAGEMENT', 'POST', '/config/vehicles', {plate_number: 'TEST-A', vehicle_type: 'VAN', max_load_kg: 100}, 201)).data;
      const request = await create();
      const body = {vehicle_id: v.id, driver_id: users.DRIVER.id, scheduled_start: '2026-11-01T10:00:00+08:00', scheduled_end: '2026-11-01T12:00:00+08:00'};
      await call('LOGISTICS', 'POST', `/requests/${request.id}/schedule`, body, 409);
      await approve(request);
      await call('SALES', 'POST', `/requests/${request.id}/schedule`, body, 403);
      await call('LOGISTICS', 'POST', `/requests/${request.id}/schedule`, {...body, scheduled_start: '2026-11-01T11:00:00+08:00'}, 422);
      await call('LOGISTICS', 'POST', `/requests/${request.id}/schedule`, body, 201);
      await call('LOGISTICS', 'POST', `/requests/${request.id}/schedule`, body, 409);
      const heavy = await create('SALES', {shipment_weight_kg: 101}); await approve(heavy);
      await call('LOGISTICS', 'POST', `/requests/${heavy.id}/schedule`, body, 422);
    });
    await t.test('concurrent vehicle overlap; cross-vehicle driver overlap; boundary adjacency; project spans days', async () => {
      const vehicles = [];
      for (const plate of ['TEST-B', 'TEST-C']) vehicles.push((await call('ADMIN', 'POST', '/config/vehicles', {plate_number: plate, vehicle_type: 'VAN', max_load_kg: 100}, 201)).data);
      const requests = await Promise.all([create('SALES', {delivery_type: 'PROJECT'}), create('PRODUCT', {delivery_type: 'PROJECT'})]);
      for (const request of requests) await approve(request);
      const body = {vehicle_id: vehicles[0].id, scheduled_start: '2026-11-01T13:00:00+08:00', scheduled_end: '2026-11-03T14:00:00+08:00'};
      const results = await Promise.all(requests.map(r => call('LOGISTICS', 'POST', `/requests/${r.id}/schedule`, body)));
      assert.deepEqual(results.map(r => r.status).sort(), [201, 409]);
      const request = await create('SALES', {delivery_type: 'PROJECT'}); await approve(request);
      await call('LOGISTICS', 'POST', `/requests/${request.id}/schedule`, {...body, vehicle_id: vehicles[1].id, driver_id: users.DRIVER.id, scheduled_start: '2026-11-01T11:00:00+08:00', scheduled_end: '2026-11-01T13:00:00+08:00'}, 409);
      await call('LOGISTICS', 'POST', `/requests/${request.id}/schedule`, {...body, vehicle_id: vehicles[1].id, driver_id: users.DRIVER.id, scheduled_start: '2026-11-01T12:00:00+08:00', scheduled_end: '2026-11-01T13:00:00+08:00'}, 201);
    });
    await t.test('concurrent schedules on different vehicles still serialize the same driver', async () => {
      const vehicles = [];
      const requests = [];
      for (const plate of ['TEST-D', 'TEST-E']) {
        vehicles.push((await call('ADMIN', 'POST', '/config/vehicles', {plate_number: plate, vehicle_type: 'VAN', max_load_kg: 100}, 201)).data);
        const request = await create('SALES', {delivery_type: 'PROJECT', requested_date: '2026-11-05'});
        await approve(request); requests.push(request);
      }
      const results = await Promise.all(requests.map((r, i) => call('LOGISTICS', 'POST', `/requests/${r.id}/schedule`, {
        vehicle_id: vehicles[i].id, driver_id: users.DRIVER.id, scheduled_start: '2026-11-05T09:00:00+08:00', scheduled_end: '2026-11-05T18:00:00+08:00'})));
      assert.deepEqual(results.map(r => r.status).sort(), [201, 409]);
    });
    await t.test('driver sees only their own assigned deliveries', async () => {
      const driverB = (await db.query("INSERT INTO app_users(full_name,email,role) VALUES ('Driver B','driver.b@test.invalid','DRIVER') RETURNING *")).rows[0];
      const tokenB = randomBytes(32).toString('hex');
      await db.query("INSERT INTO api_access_tokens(user_id,token_hash,expires_at) VALUES ($1,$2,NOW()+INTERVAL '1 hour')", [driverB.id, hashToken(tokenB)]);
      const callB = async (method, path, expected) => {
        const response = await fetch(url + path, {method, headers: {Authorization: `Bearer ${tokenB}`}});
        const json = await response.json();
        if (expected) assert.equal(response.status, expected, `${method} ${path}: ${JSON.stringify(json)}`);
        return {status: response.status, data: json};
      };

      const v = (await call('MANAGEMENT', 'POST', '/config/vehicles', {plate_number: 'TEST-POD', vehicle_type: 'VAN', max_load_kg: 100}, 201)).data;
      const request = await create('SALES', {requested_date: '2026-12-01'});
      await approve(request);
      const scheduled = (await call('LOGISTICS', 'POST', `/requests/${request.id}/schedule`,
        {vehicle_id: v.id, driver_id: users.DRIVER.id, scheduled_start: '2026-12-01T10:00:00+08:00', scheduled_end: '2026-12-01T12:00:00+08:00'}, 201)).data;

            const cookieA = await driverLogin(users.DRIVER.id);
      // 2026-12-01 is in the future, so it lands in Upcoming, not Today.
      const aList = (await callDriver(cookieA, 'GET', '/driver/deliveries?tab=upcoming', undefined, 200)).data;
      const assignedCount = (await db.query(`SELECT count(*) FROM delivery_schedules
        WHERE driver_id=$1 AND status<>'CANCELLED'
          AND (scheduled_start AT TIME ZONE 'Asia/Kuala_Lumpur')::date
              > (clock_timestamp() AT TIME ZONE 'Asia/Kuala_Lumpur')::date`, [users.DRIVER.id])).rows[0].count;
      assert.equal(aList.length, Number(assignedCount));
      const mine = aList.find(row => row.schedule_id === scheduled.id);
      assert.ok(mine, 'assigned delivery missing from list');
      assert.equal(mine.customer_name, 'UAT');
      assert.equal(mine.delivery_address, 'Kuala Lumpur');
      for (const forbidden of ['estimated_cost_rm', 'pricing_snapshot', 'policy_snapshot']) assert.ok(!(forbidden in mine), `${forbidden} leaked to driver`);

      const aDetail = (await callDriver(cookieA, 'GET', `/driver/deliveries/${scheduled.id}`, undefined, 200)).data;
      assert.equal(aDetail.schedule_id, scheduled.id);

      // Driver B has no assignments, and cannot open driver A's delivery.
      const cookieB = await driverLogin(driverB.id);
      assert.equal((await callDriver(cookieB, 'GET', '/driver/deliveries', undefined, 200)).data.length, 0);
      await callDriver(cookieB, 'GET', `/driver/deliveries/${scheduled.id}`, undefined, 404);
      // The session check runs before any role is known, so a token yields 401, not 403.
      for (const role of ['LOGISTICS', 'MANAGEMENT', 'ADMIN', 'SALES']) await call(role, 'GET', '/driver/deliveries', undefined, 401);
      await call(null, 'GET', '/driver/deliveries', undefined, 401); 
    });
      
          await t.test('driver login links are single-use, expiring and revocable', async () => {
      // Sales may not create login links.
      await call('SALES', 'POST', `/drivers/${users.DRIVER.id}/login-link`, undefined, 403);

      const link = (await call('LOGISTICS', 'POST', `/drivers/${users.DRIVER.id}/login-link`, undefined, 201)).data;
      const secret = link.url.split('/').pop();
      const open = s => fetch(`${url.replace(/\/api$/, '')}/api/driver-login/${s}`, {redirect: 'manual'});

      // First open works and redirects.
      assert.equal((await open(secret)).status, 302);
      // Second open fails: the link is spent.
      assert.equal((await open(secret)).status, 404);

      // An expired link fails.
      const stale = (await call('LOGISTICS', 'POST', `/drivers/${users.DRIVER.id}/login-link`, undefined, 201)).data;
            // Move created_at back too, so the expires_at > created_at check still holds.
      await db.query("UPDATE driver_login_links SET created_at=NOW()-INTERVAL '20 minutes', expires_at=NOW()-INTERVAL '5 minutes' WHERE driver_id=$1 AND used_at IS NULL", [users.DRIVER.id]);
      assert.equal((await open(stale.url.split('/').pop())).status, 404);

      // Logout ends the session.
      const cookie = await driverLogin(users.DRIVER.id);
      await callDriver(cookie, 'GET', '/driver/me', undefined, 200);
      await callDriver(cookie, 'POST', '/driver/logout', undefined, 200);
      await callDriver(cookie, 'GET', '/driver/me', undefined, 401);

      // Revoking all sessions ends live ones.
      const c1 = await driverLogin(users.DRIVER.id);
      await call('LOGISTICS', 'POST', `/drivers/${users.DRIVER.id}/revoke-sessions`, undefined, 200);
      await callDriver(c1, 'GET', '/driver/me', undefined, 401);

      // Deactivating the driver ends access at once.
      const c2 = await driverLogin(users.DRIVER.id);
      await db.query('UPDATE app_users SET is_active=FALSE WHERE id=$1', [users.DRIVER.id]);
      await callDriver(c2, 'GET', '/driver/me', undefined, 401);
      await db.query('UPDATE app_users SET is_active=TRUE WHERE id=$1', [users.DRIVER.id]);

      // A driver with no phone on file cannot be sent a link.
      await db.query('DELETE FROM driver_contacts WHERE driver_id=$1', [users.DRIVER.id]);
      await call('LOGISTICS', 'POST', `/drivers/${users.DRIVER.id}/login-link`, undefined, 422);
    });


    await t.test('U19 both normal departures work and wrong dates/runs are rejected', async () => {
      const vehicle = (await call('MANAGEMENT', 'POST', '/config/vehicles', {plate_number: 'UAT-RUNS', vehicle_type: 'VAN', max_load_kg: 100}, 201)).data;
      for (const [run, hour, wrongHour] of [['MORNING', '10', '15'], ['AFTERNOON', '15', '10']]) {
        const request = await create('SALES', {requested_date: '2026-11-07', preferred_run: run}); await approve(request);
        const body = {vehicle_id: vehicle.id, scheduled_start: `2026-11-07T${hour}:00:00+08:00`, scheduled_end: `2026-11-07T${Number(hour) + 1}:00:00+08:00`};
        await call('LOGISTICS', 'POST', `/requests/${request.id}/schedule`, {...body, scheduled_start: `2026-11-07T${wrongHour}:00:00+08:00`, scheduled_end: '2026-11-07T18:00:00+08:00'}, 422);
        await call('LOGISTICS', 'POST', `/requests/${request.id}/schedule`, {...body, scheduled_start: `2026-11-08T${hour}:00:00+08:00`, scheduled_end: '2026-11-08T18:00:00+08:00'}, 422);
        await call('LOGISTICS', 'POST', `/requests/${request.id}/schedule`, body, 201);
        assert.equal((await get(request)).schedules.length, 1);
      }
    });
    await t.test('U21 inactive vehicle, unknown capacity, wrong type, non-driver and inactive driver are rejected', async () => {
      const vehicle = (await call('MANAGEMENT', 'POST', '/config/vehicles', {plate_number: 'UAT-RESOURCES', vehicle_type: 'VAN', max_load_kg: 100}, 201)).data;
      const request = await create('SALES', {requested_date: '2026-11-09'}); await approve(request);
      const body = {vehicle_id: vehicle.id, scheduled_start: '2026-11-09T10:00:00+08:00', scheduled_end: '2026-11-09T12:00:00+08:00'};
      // Fixture changes stay inside the isolated test schema.
      await db.query('UPDATE vehicles SET is_active=FALSE WHERE id=$1', [vehicle.id]);
      await call('LOGISTICS', 'POST', `/requests/${request.id}/schedule`, body, 422);
      await db.query('UPDATE vehicles SET is_active=TRUE,max_load_kg=NULL WHERE id=$1', [vehicle.id]);
      await call('LOGISTICS', 'POST', `/requests/${request.id}/schedule`, body, 422);
      await db.query('UPDATE vehicles SET max_load_kg=100 WHERE id=$1', [vehicle.id]);
      await call('LOGISTICS', 'POST', `/requests/${request.id}/schedule`, {...body, driver_id: users.SALES.id}, 422);
      await db.query('UPDATE app_users SET is_active=FALSE WHERE id=$1', [users.DRIVER.id]);
      try { await call('LOGISTICS', 'POST', `/requests/${request.id}/schedule`, {...body, driver_id: users.DRIVER.id}, 422); }
      finally { await db.query('UPDATE app_users SET is_active=TRUE WHERE id=$1', [users.DRIVER.id]); }
      assert.equal((await get(request)).schedules.length, 0);
      const typed = await create('SALES', {requested_date: '2026-11-09', requested_vehicle_type: 'TRUCK'}); await approve(typed);
      await call('LOGISTICS', 'POST', `/requests/${typed.id}/schedule`, body, 422);
      assert.equal((await get(typed)).schedules.length, 0);
    });
    await t.test('shared trips: Sales privacy, capacity, zones, concurrency and legacy conflicts', async () => {
      const day='2030-11-01';
      const vehicle=(await call('ADMIN','POST','/config/vehicles',{plate_number:'SHARED-TEST',vehicle_type:'VAN',max_load_kg:100},201)).data;
      const body={date:day,run:'MORNING',delivery_zone:'Local',vehicle_id:vehicle.id,driver_id:users.DRIVER.id,max_stops:2,scheduled_end:`${day}T12:00:00+08:00`};
      const available=async (extra='')=>(await call('SALES','GET',`/availability?date=${day}&zone=Local${extra}`,undefined,200)).data;
      assert.equal((await available()).runs[0].status,'NOT_PLANNED');
      await call(null,'GET',`/availability?date=${day}`,undefined,401);
      await call('DRIVER','GET',`/availability?date=${day}`,undefined,403);
      await call('SALES','GET','/availability?date=2030-02-30',undefined,400);
      await call('SALES','GET',`/availability?date=${day}&weight_kg=-1`,undefined,400);
      await call('SALES','POST','/trips',body,403);
      await call('LOGISTICS','POST','/trips',{...body,max_stops:0},400);
      await call('LOGISTICS','POST','/trips',{...body,driver_id:users.SALES.id},422);
      const trip=(await call('LOGISTICS','POST','/trips',body,201)).data;
      const week=(await call('SALES','GET','/availability?date=2030-10-28&days=7&zone=Local',undefined,200)).data;
      assert.equal(week.days.length,7);
      assert.deepEqual(week.days.map(d=>d.date),['2030-10-28','2030-10-29','2030-10-30','2030-10-31','2030-11-01','2030-11-02','2030-11-03']);
      assert.equal(week.days[4].runs[0].status,'AVAILABLE');
      assert.equal(week.days[3].runs[0].status,'NOT_PLANNED');
      assert.ok(!('plate_number' in week.days[4].runs[0].trips[0]));
      assert.equal((await call('SALES','GET','/availability?date=2030-11-02&days=7',undefined,200)).data.days.flatMap(d=>d.runs.flatMap(r=>r.trips)).length,0);
      await call('SALES','GET',`/availability?date=${day}&days=365`,undefined,400);
      await call('LOGISTICS','POST','/trips',body,409);
      const view=await available();
      assert.equal(view.runs[0].status,'AVAILABLE');
      assert.equal(view.runs[1].status,'NOT_PLANNED');
      assert.equal(view.runs[0].trips[0].remaining_kg,100);
      for(const name of ['plate_number','driver_name','customer_name','delivery_address','driver_id']) assert.ok(!(name in view.runs[0].trips[0]));
      assert.equal((await available('&weight_kg=101')).runs[0].status,'NO_FIT');
      const make=async patch=>{const r=await create('SALES',{requested_date:day,delivery_zone:'Local',...patch});await approve(r);return r;};
      const wrongZone=await make({delivery_zone:'North'});
      await call('LOGISTICS','POST',`/requests/${wrongZone.id}/trip`,{trip_id:trip.id},422);
      const wrongRun=await make({preferred_run:'AFTERNOON'});
      await call('LOGISTICS','POST',`/requests/${wrongRun.id}/trip`,{trip_id:trip.id},422);
      const wrongDate=await make({requested_date:'2030-11-02'});
      await call('LOGISTICS','POST',`/requests/${wrongDate.id}/trip`,{trip_id:trip.id},422);
      const wrongType=await make({requested_vehicle_type:'TRUCK'});
      await call('LOGISTICS','POST',`/requests/${wrongType.id}/trip`,{trip_id:trip.id},422);
      const project=await make({delivery_type:'PROJECT'});
      await call('LOGISTICS','POST',`/requests/${project.id}/trip`,{trip_id:trip.id},422);
      const pending=await create('SALES',{requested_date:day,delivery_zone:'Local'});
      await call('LOGISTICS','POST',`/requests/${pending.id}/trip`,{trip_id:trip.id},409);
      const r1=await make({shipment_weight_kg:60});
      await call('SALES','POST',`/requests/${r1.id}/trip`,{trip_id:trip.id},403);
      await call('LOGISTICS','POST',`/requests/${r1.id}/trip`,{trip_id:trip.id,shipment_weight_kg:1},400);
      await call('LOGISTICS','POST',`/requests/${r1.id}/trip`,{trip_id:trip.id},201);
      const remaining=(await available()).runs[0].trips[0];
      assert.equal(remaining.remaining_kg,40);assert.equal(remaining.remaining_stops,1);
      await call('LOGISTICS','POST',`/requests/${r1.id}/trip`,{trip_id:trip.id},409);
      await call('LOGISTICS','POST',`/trips/${trip.id}/cancel`,{reason:'Test'},409);
      const heavy=await make({shipment_weight_kg:41});
      await call('LOGISTICS','POST',`/requests/${heavy.id}/trip`,{trip_id:trip.id},409);
      const candidates=[await make({shipment_weight_kg:20}),await make({shipment_weight_kg:20})];
      const results=await Promise.all(candidates.map(r=>call('LOGISTICS','POST',`/requests/${r.id}/trip`,{trip_id:trip.id})));
      assert.deepEqual(results.map(r=>r.status).sort(),[201,409]);
      assert.equal((await available()).runs[0].status,'FULL');
      const legacy=await make({});
      await call('LOGISTICS','POST',`/requests/${legacy.id}/schedule`,{vehicle_id:vehicle.id,scheduled_start:`${day}T10:00:00+08:00`,scheduled_end:`${day}T11:00:00+08:00`},409);
      const afternoon=(await call('LOGISTICS','POST','/trips',{...body,run:'AFTERNOON',scheduled_end:`${day}T18:00:00+08:00`},201)).data;
      await call('SALES','POST',`/trips/${afternoon.id}/cancel`,{reason:'Test'},403);
      await call('LOGISTICS','POST',`/trips/${afternoon.id}/cancel`,{reason:'Vehicle no longer required'},200);
      assert.equal((await available()).runs[1].status,'NOT_PLANNED');
      assert.ok(Number((await db.query("SELECT count(*) FROM configuration_audit_records WHERE entity_type='delivery_trip'")).rows[0].count)>=5);
      // Cancelled deliveries release capacity; completed stops still consume the trip budget.
      await db.query("UPDATE delivery_schedules SET status='CANCELLED' WHERE delivery_request_id=$1",[r1.id]);
      assert.equal((await available()).runs[0].status,'LIMITED');
      await db.query('UPDATE vehicles SET is_active=FALSE WHERE id=$1',[vehicle.id]);
      assert.equal((await available()).runs[0].status,'CHECK_LOGISTICS');
      await call('LOGISTICS','POST',`/requests/${heavy.id}/trip`,{trip_id:trip.id},422);
      await db.query('UPDATE vehicles SET is_active=TRUE WHERE id=$1',[vehicle.id]);
    });
    await t.test('correct the same request with fresh approvals and preserve original requirements/history; undo mistaken planned bookings',async()=>{
      const patch={requested_date:'2032-11-01',delivery_zone:'Local'};
      const request=await create('SALES',patch);await approve(request);
      const original=await get(request);
      const count=(await db.query('SELECT count(*) FROM delivery_requests')).rows[0].count;
      const changed={...input,...patch,delivery_zone:'North',preferred_run:'AFTERNOON'};
      const correction={request:changed,reason:'Wrong zone and run selected',approval_instance_id:original.approval_instance.id};
      await call('PRODUCT','POST',`/requests/${request.id}/correct`,correction,404);
      await call('DRIVER','POST',`/requests/${request.id}/correct`,correction,403);
      await call('SALES','POST',`/requests/${request.id}/correct`,{...correction,reason:''},400);
      await call('SALES','POST',`/requests/${request.id}/correct`,{...correction,request:{...changed,estimated_cost_rm:1}},400);
      const saved=(await call('SALES','POST',`/requests/${request.id}/correct`,correction,200)).data;
      assert.equal(saved.request.id,request.id);assert.equal(saved.request.status,'PENDING');
      assert.equal(saved.request.requested_by,users.SALES.id);
      assert.equal((await db.query('SELECT count(*) FROM delivery_requests')).rows[0].count,count);
      let view=await get(request);
      assert.equal(view.request.delivery_zone,'North');assert.equal(view.history.length,original.history.length);
      assert.equal(view.previous_approvals[0].request_snapshot.delivery_zone,'Local');
      assert.equal(view.previous_approvals[0].status,'APPROVED');
      assert.equal(view.changes[0].after_value.reason,correction.reason);
      assert.deepEqual((await db.query('SELECT * FROM delivery_approval_instance_steps WHERE approval_instance_id=$1 ORDER BY step_order,id',[original.approval_instance.id])).rows,original.steps);
      await call('LOGISTICS','POST',`/requests/${request.id}/approvals/${original.steps[0].id}`,{decision:'APPROVED'},404);
      await call('SALES','POST',`/requests/${request.id}/correct`,correction,409);
      const vehicle=(await call('ADMIN','POST','/config/vehicles',{plate_number:'CORRECTION-VAN',vehicle_type:'VAN',max_load_kg:100},201)).data;
      const booking={vehicle_id:vehicle.id,driver_id:users.DRIVER.id,scheduled_start:'2032-11-01T15:00:00+08:00',scheduled_end:'2032-11-01T17:00:00+08:00'};
      await call('LOGISTICS','POST',`/requests/${request.id}/schedule`,booking,409);
      await approve(request);
      const schedule=(await call('LOGISTICS','POST',`/requests/${request.id}/schedule`,booking,201)).data;
      view=await get(request);
      const next={...correction,approval_instance_id:view.approval_instance.id,request:{...changed,requested_date:'2032-11-02'}};
      await call('LOGISTICS','POST',`/requests/${request.id}/correct`,next,409);
      await call('SALES','POST',`/schedules/${schedule.id}/undo`,{reason:'Misclick'},403);
      await call('LOGISTICS','POST',`/schedules/${schedule.id}/undo`,{reason:''},400);
      await db.query("UPDATE delivery_schedules SET status='IN_PROGRESS' WHERE id=$1",[schedule.id]);
      await call('LOGISTICS','POST',`/schedules/${schedule.id}/undo`,{reason:'Misclick'},409);
      await db.query("UPDATE delivery_schedules SET status='PLANNED' WHERE id=$1",[schedule.id]);
      await call('LOGISTICS','POST',`/schedules/${schedule.id}/undo`,{reason:'Wrong vehicle selection'},200);
      await call('LOGISTICS','POST',`/schedules/${schedule.id}/undo`,{reason:'Again'},409);
      assert.equal((await get(request)).schedules[0].status,'CANCELLED');
      // A correction by Logistics must evaluate the original requester's role, not the editor's role.
      await call('ADMIN','POST','/config/workflows',{name:'Sales correction role test',description:null,conditions:{all:[{field:'requester_role',op:'eq',value:'SALES'}]},priority:0,is_active:true,steps:[{step_order:1,approver_role:'MANAGEMENT',is_required:true}]},201);
      await call('LOGISTICS','POST',`/requests/${request.id}/correct`,next,200);
      view=await get(request);
      assert.equal(view.approval_instance.workflow_name_snapshot,'Sales correction role test');
      assert.equal(view.request.requested_date,'2032-11-02');
      assert.equal(view.previous_approvals.length,2);
      await approve(request);
      const another=await create('SALES',{...patch,requested_date:'2032-11-03'});
      const pending=await get(another);
      const body={request:{...input,...patch,requested_date:'2032-11-03'},reason:'Concurrent change',approval_instance_id:pending.approval_instance.id};
      const concurrent=await Promise.all([1,2].map(()=>call('SALES','POST',`/requests/${another.id}/correct`,body)));
      assert.deepEqual(concurrent.map(r=>r.status).sort(),[200,409]);
    });
    await t.test('weekly schedule includes exclusive bookings and multi-day project reservations without leaking customer details',async()=>{
      const vehicle=(await call('ADMIN','POST','/config/vehicles',{plate_number:'WEEKLY-EXCLUSIVE',vehicle_type:'VAN',max_load_kg:100},201)).data;
      const request=await create('SALES',{requested_date:'2034-03-01',delivery_zone:'Local'});await approve(request);
      const available=async (day,role='SALES')=>(await call(role,'GET',`/availability?date=${day}&days=7&zone=Local`,undefined,200)).data;
      assert.equal((await available('2034-03-01')).runs[0].status,'NOT_PLANNED');
      const booking=(await call('LOGISTICS','POST',`/requests/${request.id}/schedule`,{vehicle_id:vehicle.id,driver_id:users.DRIVER.id,scheduled_start:'2034-03-01T10:00:00+08:00',scheduled_end:'2034-03-01T12:00:00+08:00'},201)).data;
      const normal=await available('2034-03-01');
      assert.equal(normal.runs[0].status,'RESERVED');assert.equal(normal.runs[0].reservations.length,1);
      assert.equal(normal.runs[0].trips.length,0);assert.equal(normal.runs[1].reservations.length,0);
      for(const key of ['request_id','customer_name','delivery_address','driver_name','plate_number','driver_id']) assert.ok(!(key in normal.runs[0].reservations[0]));
      assert.equal((await available('2034-03-01','LOGISTICS')).runs[0].reservations[0].request_id,request.id);
      const project=await create('SALES',{delivery_type:'PROJECT',preferred_run:null,requested_date:'2034-03-01',delivery_zone:'Local'});await approve(project);
      await call('LOGISTICS','POST',`/requests/${project.id}/schedule`,{vehicle_id:vehicle.id,scheduled_start:'2034-03-01T16:00:00+08:00',scheduled_end:'2034-03-03T10:00:00+08:00'},201);
      const span=await available('2034-03-02');
      assert.equal(span.days[0].runs[0].reservations[0].delivery_type,'PROJECT');
      assert.equal(span.days[0].runs[1].status,'RESERVED');
      assert.equal(span.days[1].runs[0].reservations.length,0);
      await call('LOGISTICS','POST',`/schedules/${booking.id}/undo`,{reason:'Test release'},200);
      assert.equal((await available('2034-03-01')).runs[0].status,'NOT_PLANNED');
    });
    await t.test('resource editing/status enforces roles, booked capacity, trip reservations, token revocation and audit',async()=>{
      const driver=(await call('MANAGEMENT','POST','/config/drivers',{full_name:'Editable Driver',email:'editable-driver@example.test',phone_number:'0123456789'},201)).data;
      const vehicle=(await call('MANAGEMENT','POST','/config/vehicles',{plate_number:'EDIT-RESOURCE',vehicle_type:'VAN',max_load_kg:100},201)).data;
      const driverBody={full_name:'Corrected Driver',email:'corrected-driver@example.test',phone_number:'01123456789'};
      const vehicleBody={plate_number:'CORRECTED-RESOURCE',vehicle_type:'VAN',max_load_kg:100};
      for(const role of ['SALES','PROCUREMENT','PRODUCT','DRIVER']) {
        await call(role,'GET','/config/drivers',undefined,403);
        await call(role,'PUT',`/config/drivers/${driver.id}`,driverBody,403);
        await call(role,'PUT',`/config/vehicles/${vehicle.id}`,vehicleBody,403);
        await call(role,'PATCH',`/config/vehicles/${vehicle.id}/status`,{is_active:false,reason:'Test'},403);
        await call(role,'PATCH',`/config/drivers/${driver.id}/status`,{is_active:false,reason:'Test'},403);
      }
      await call('ADMIN','PUT',`/config/drivers/${users.SALES.id}`,driverBody,404);
      await call('ADMIN','PUT',`/config/drivers/${driver.id}`,{...driverBody,role:'ADMIN'},400);
      await call('ADMIN','PUT',`/config/drivers/${driver.id}`,{...driverBody,email:users.ADMIN.email},409);
      await call('ADMIN','PUT',`/config/vehicles/${vehicle.id}`,{...vehicleBody,max_load_kg:0},400);
      await call('ADMIN','PATCH',`/config/vehicles/${vehicle.id}/status`,{is_active:'false',reason:'Test'},400);
      await call('ADMIN','PATCH',`/config/vehicles/${vehicle.id}/status`,{is_active:false,reason:''},400);
      assert.equal((await call('ADMIN','PUT',`/config/drivers/${driver.id}`,driverBody,200)).data.phone_number,'+601123456789');
      await call('MANAGEMENT','PUT',`/config/vehicles/${vehicle.id}`,vehicleBody,200);
      tokens.TEMP_DRIVER=randomBytes(32).toString('hex');
      await db.query("INSERT INTO api_access_tokens(user_id,token_hash,expires_at) VALUES($1,$2,NOW()+INTERVAL '1 hour')",[driver.id,hashToken(tokens.TEMP_DRIVER)]);
      await call('TEMP_DRIVER','GET','/me',undefined,200);
      await call('ADMIN','PATCH',`/config/drivers/${driver.id}/status`,{is_active:false,reason:'Temporarily unavailable'},200);
      assert.ok(!(await call('LOGISTICS','GET','/drivers',undefined,200)).data.some(d=>d.id===driver.id));
      assert.equal((await call('ADMIN','GET','/config/drivers',undefined,200)).data.find(d=>d.id===driver.id).is_active,false);
      await call('TEMP_DRIVER','GET','/me',undefined,401);
      await call('ADMIN','PATCH',`/config/drivers/${driver.id}/status`,{is_active:true,reason:'Returned to duty'},200);
      await call('TEMP_DRIVER','GET','/me',undefined,401);
      const day='2036-11-01';
      const trip=(await call('LOGISTICS','POST','/trips',{date:day,run:'MORNING',delivery_zone:'Local',vehicle_id:vehicle.id,driver_id:driver.id,max_stops:3,scheduled_end:`${day}T12:00:00+08:00`},201)).data;
      for(const kind of ['vehicles','drivers']) await call('ADMIN','PATCH',`/config/${kind}/${kind==='vehicles'?vehicle.id:driver.id}/status`,{is_active:false,reason:'Unavailable'},409);
      const schedules=[];
      for(let i=0;i<2;i++) {
        const request=await create('SALES',{requested_date:day,delivery_zone:'Local',shipment_weight_kg:40,requested_vehicle_type:'VAN'});await approve(request);
        schedules.push((await call('LOGISTICS','POST',`/requests/${request.id}/trip`,{trip_id:trip.id},201)).data);
      }
      await call('ADMIN','PUT',`/config/vehicles/${vehicle.id}`,{...vehicleBody,max_load_kg:70},409);
      await call('ADMIN','PUT',`/config/vehicles/${vehicle.id}`,{...vehicleBody,max_load_kg:80},200);
      await call('ADMIN','PUT',`/config/vehicles/${vehicle.id}`,{...vehicleBody,vehicle_type:'TRUCK'},409);
      for(const schedule of schedules) await call('LOGISTICS','POST',`/schedules/${schedule.id}/undo`,{reason:'Reassign delivery'},200);
      await call('ADMIN','PATCH',`/config/vehicles/${vehicle.id}/status`,{is_active:false,reason:'Unavailable'},409);
      await call('LOGISTICS','POST',`/trips/${trip.id}/cancel`,{reason:'No longer needed'},200);
      await call('ADMIN','PATCH',`/config/vehicles/${vehicle.id}/status`,{is_active:false,reason:'Maintenance'},200);
      await call('ADMIN','PATCH',`/config/vehicles/${vehicle.id}/status`,{is_active:true,reason:'Maintenance complete'},200);
      assert.equal((await db.query('SELECT count(*) FROM delivery_schedules WHERE trip_id=$1',[trip.id])).rows[0].count,'2');
      const records=(await db.query("SELECT * FROM configuration_audit_records WHERE entity_type='vehicle' AND entity_id=$1 ORDER BY id",[vehicle.id])).rows;
      assert.ok(records.some(r=>r.before_value?.is_active===true && r.after_value.is_active===false && r.after_value.reason==='Maintenance'));
      assert.ok(records.some(r=>r.before_value?.plate_number==='EDIT-RESOURCE' && r.after_value.plate_number==='CORRECTED-RESOURCE'));
      // A concurrent booking and deactivation must not leave a new assignment on an inactive vehicle.
      const raceVehicle=(await call('ADMIN','POST','/config/vehicles',{plate_number:'RESOURCE-RACE',vehicle_type:'VAN',max_load_kg:100},201)).data;
      const request=await create('SALES',{requested_date:day});await approve(request);
      const race=await Promise.all([
        call('LOGISTICS','POST',`/requests/${request.id}/schedule`,{vehicle_id:raceVehicle.id,scheduled_start:`${day}T10:00:00+08:00`,scheduled_end:`${day}T12:00:00+08:00`}),
        call('ADMIN','PATCH',`/config/vehicles/${raceVehicle.id}/status`,{is_active:false,reason:'Concurrent test'})
      ]);
      assert.ok(JSON.stringify(race.map(r=>r.status))==='[201,409]' || JSON.stringify(race.map(r=>r.status))==='[422,200]');
    });
    await t.test('Logistics manages drivers and vehicles without receiving Management configuration access',async()=>{
      for(const path of ['/config/workflows','/config/policies','/config/pricing','/config/audit']) await call('LOGISTICS','GET',path,undefined,403);
      await call('LOGISTICS','POST','/config/workflows',{},403);
      await call('LOGISTICS','POST','/config/policies',{},403);
      await call('LOGISTICS','PUT','/config/pricing/NORMAL',{base_cost_rm:1,per_kg_rm:0},403);
      const driver=(await call('LOGISTICS','POST','/config/drivers',{full_name:'Logistics Driver',email:'logistics-driver@example.test',phone_number:'0123456789'},201)).data;
      const vehicle=(await call('LOGISTICS','POST','/config/vehicles',{plate_number:'LOGISTICS-RESOURCE',vehicle_type:'VAN',max_load_kg:100},201)).data;
      await call('LOGISTICS','PUT',`/config/drivers/${driver.id}`,{full_name:'Logistics Edited Driver',email:'logistics-edited@example.test',phone_number:'01123456789'},200);
      await call('LOGISTICS','PUT',`/config/vehicles/${vehicle.id}`,{plate_number:'LOGISTICS-EDITED',vehicle_type:'VAN',max_load_kg:120},200);
      for(const active of [false,true]) {
        await call('LOGISTICS','PATCH',`/config/drivers/${driver.id}/status`,{is_active:active,reason:'Logistics test'},200);
        await call('LOGISTICS','PATCH',`/config/vehicles/${vehicle.id}/status`,{is_active:active,reason:'Logistics test'},200);
        assert.equal((await call('LOGISTICS','GET','/config/drivers',undefined,200)).data.find(d=>d.id===driver.id).is_active,active);
      }
      const record=(await db.query("SELECT actor_id FROM configuration_audit_records WHERE entity_type='driver' AND entity_id=$1 ORDER BY id DESC LIMIT 1",[driver.id])).rows[0];
      assert.equal(record.actor_id,users.LOGISTICS.id);
    });
    await t.test('availability Limited thresholds are configurable and allow booking; full/no-fit/past remain distinct',async()=>{
      for(const role of ['SALES','PROCUREMENT','PRODUCT','LOGISTICS','DRIVER']) {
        await call(role,'GET','/config/availability',undefined,403);
        await call(role,'PUT','/config/availability',{limited_load_percent:10,limited_stops:0},403);
      }
      for(const body of [{limited_load_percent:-1,limited_stops:1},{limited_load_percent:101,limited_stops:1},{limited_load_percent:20,limited_stops:1.5},{limited_load_percent:20,limited_stops:1,status:'AVAILABLE'}]) await call('ADMIN','PUT','/config/availability',body,400);
      const vehicle=(await call('ADMIN','POST','/config/vehicles',{plate_number:'LIMITED-TEST',vehicle_type:'VAN',max_load_kg:100},201)).data;
      const day='2040-11-01';
      const tripBody={date:day,run:'MORNING',delivery_zone:'Local',vehicle_id:vehicle.id,driver_id:users.DRIVER.id,max_stops:10,scheduled_end:`${day}T12:00:00+08:00`};
      const trip=(await call('LOGISTICS','POST','/trips',tripBody,201)).data;
      await call('LOGISTICS','POST','/trips',{...tripBody,run:'AFTERNOON',max_stops:1,scheduled_end:`${day}T17:00:00+08:00`},201);
      const available=async extra=>(await call('SALES','GET',`/availability?date=${day}${extra ?? ''}`,undefined,200)).data;
      assert.equal((await available()).runs[1].status,'LIMITED');
      const heavy=await create('SALES',{requested_date:day,delivery_zone:'Local',shipment_weight_kg:80});await approve(heavy);
      await call('LOGISTICS','POST',`/requests/${heavy.id}/trip`,{trip_id:trip.id},201);
      assert.equal((await available()).runs[0].status,'LIMITED');
      assert.equal((await available('&weight_kg=20.01')).runs[0].status,'NO_FIT');
      await call('MANAGEMENT','PUT','/config/availability',{limited_load_percent:10,limited_stops:0},200);
      assert.equal((await available()).runs[0].status,'AVAILABLE');
      assert.equal((await available()).runs[1].status,'AVAILABLE');
      await call('ADMIN','PUT','/config/availability',{limited_load_percent:20,limited_stops:1},200);
      const last=await create('SALES',{requested_date:day,delivery_zone:'Local',shipment_weight_kg:20});await approve(last);
      await call('LOGISTICS','POST',`/requests/${last.id}/trip`,{trip_id:trip.id},201);
      assert.equal((await available()).runs[0].status,'FULL');
      assert.equal((await call('SALES','GET','/availability?date=2020-01-01',undefined,200)).data.runs[0].status,'DEPARTED');
      const audit=(await db.query("SELECT * FROM configuration_audit_records WHERE entity_type='availability' ORDER BY id")).rows;
      assert.equal(audit.length,2);assert.equal(audit[0].actor_id,users.MANAGEMENT.id);
      assert.equal(audit[0].before_value.limited_load_percent,20);assert.equal(audit[0].after_value.limited_load_percent,10);
    });

    await t.test('POD links are single-use, expiring, revocable and return a full URL', async () => {
      const secretOf = link => link.url.split('/pod/')[1];
      const v = (await call('MANAGEMENT', 'POST', '/config/vehicles', {plate_number: 'TEST-LINK', vehicle_type: 'VAN', max_load_kg: 100}, 201)).data;
      const request = await create('SALES', {requested_date: '2026-12-02'});
      await approve(request);
      const scheduled = (await call('LOGISTICS', 'POST', `/requests/${request.id}/schedule`,
        {vehicle_id: v.id, driver_id: users.DRIVER.id, scheduled_start: '2026-12-02T10:00:00+08:00', scheduled_end: '2026-12-02T12:00:00+08:00'}, 201)).data;

      // Only staff may create a link.
      await call('DRIVER', 'POST', `/schedules/${scheduled.id}/pod-link`, undefined, 403);
      await call('SALES', 'POST', `/schedules/${scheduled.id}/pod-link`, undefined, 403);
      await call(null, 'POST', `/schedules/${scheduled.id}/pod-link`, undefined, 401);

      // A full URL is returned once; the database only holds the hash.
      const first = (await call('LOGISTICS', 'POST', `/schedules/${scheduled.id}/pod-link`, undefined, 201)).data;
      assert.match(first.url, /\/pod\/[a-f0-9]{64}$/);
      assert.ok(!('secret' in first), 'raw secret returned outside the URL');
      const stored = (await db.query('SELECT token_hash FROM pod_links WHERE id=$1', [first.id])).rows[0].token_hash;
      assert.notEqual(stored, secretOf(first));
      assert.equal((await resolveLink(db, secretOf(first))).schedule_id, scheduled.id);

      // A replacement link revokes the previous one.
      const second = (await call('LOGISTICS', 'POST', `/schedules/${scheduled.id}/pod-link`, undefined, 201)).data;
      assert.equal(await resolveLink(db, secretOf(first)), null);
      assert.equal((await resolveLink(db, secretOf(second))).schedule_id, scheduled.id);

      // Revocation ends the live link.
      await call('LOGISTICS', 'DELETE', `/schedules/${scheduled.id}/pod-link`, undefined, 200);
      assert.equal(await resolveLink(db, secretOf(second)), null);
      await call('LOGISTICS', 'DELETE', `/schedules/${scheduled.id}/pod-link`, undefined, 404);

      // Expired links are refused.
      const third = (await call('LOGISTICS', 'POST', `/schedules/${scheduled.id}/pod-link`, undefined, 201)).data;
      await db.query("UPDATE pod_links SET expires_at=NOW()-INTERVAL '1 second' WHERE id=$1", [third.id]);
      assert.equal(await resolveLink(db, secretOf(third)), null);

      // Used links are refused, and a closed schedule cannot get a new link.
      const fourth = (await call('LOGISTICS', 'POST', `/schedules/${scheduled.id}/pod-link`, undefined, 201)).data;
      await db.query('UPDATE pod_links SET used_at=NOW() WHERE id=$1', [fourth.id]);
      assert.equal(await resolveLink(db, secretOf(fourth)), null);
      await db.query("UPDATE delivery_schedules SET status='COMPLETED' WHERE id=$1", [scheduled.id]);
      await call('LOGISTICS', 'POST', `/schedules/${scheduled.id}/pod-link`, undefined, 409);

      // Malformed and unknown secrets get the same answer.
      assert.equal(await resolveLink(db, 'not-a-secret'), null);
      assert.equal(await resolveLink(db, randomBytes(32).toString('hex')), null);
    });

    await t.test('POD submission closes the attempt and keeps the request bookable', async () => {
      const secretOf = link => link.url.split('/pod/')[1];
      const v = (await call('MANAGEMENT', 'POST', '/config/vehicles', {plate_number: 'TEST-SUBMIT', vehicle_type: 'VAN', max_load_kg: 100}, 201)).data;
      const request = await create('SALES', {requested_date: '2026-12-03'});
      await approve(request);
      const scheduled = (await call('LOGISTICS', 'POST', `/requests/${request.id}/schedule`,
        {vehicle_id: v.id, driver_id: users.DRIVER.id, scheduled_start: '2026-12-03T10:00:00+08:00', scheduled_end: '2026-12-03T12:00:00+08:00'}, 201)).data;
      const link = (await call('LOGISTICS', 'POST', `/schedules/${scheduled.id}/pod-link`, undefined, 201)).data;
      const secret = secretOf(link);

      // The driver sees the delivery without any bearer token.
           const view = (await call(null, 'GET', `/api/pod/${secret}`, undefined, 200)).data;
      assert.equal(view.delivery.schedule_id, scheduled.id);
      assert.equal(view.delivery.customer_name, 'UAT');
      assert.ok(!('estimated_cost_rm' in view.delivery), 'cost leaked to driver');
      assert.ok(view.failure_reasons.length > 0);

      // Bad submissions are refused and change nothing.
      await call(null, 'POST', `/pod/${secret}/submit`, {}, 400);
      await call(null, 'POST', `/pod/${secret}/submit`, {outcome: 'CANCELLED'}, 400);
      assert.equal((await db.query('SELECT status FROM delivery_schedules WHERE id=$1', [scheduled.id])).rows[0].status, 'PLANNED');

      // A successful submission completes the schedule and consumes the link in one transaction.
      const done = (await call(null, 'POST', `/pod/${secret}/submit`,
      {outcome: 'COMPLETED', recipient_name: 'Aminah', recipient_phone: '012-3456789', latitude: 3.139, longitude: 101.6869, gps_accuracy_m: 12}, 200)).data;
      assert.equal(done.schedule_status, 'COMPLETED');
      assert.equal((await db.query('SELECT status FROM delivery_schedules WHERE id=$1', [scheduled.id])).rows[0].status, 'COMPLETED');
      const linkRow = (await db.query('SELECT used_at FROM pod_links WHERE id=$1', [link.id])).rows[0];
      assert.ok(linkRow.used_at, 'link was not consumed');

      // The same link cannot be used twice, and the closed attempt cannot be reopened.
      await call(null, 'POST', `/pod/${secret}/submit`, {outcome: 'COMPLETED', recipient_name: 'UAT Receiver', recipient_phone: '012-3456789'}, 404);
            await call(null, 'GET', `/api/pod/${secret}`, undefined, 404);
      // A second driver's link must not reach this delivery.
      const other = (await call('LOGISTICS', 'POST', `/schedules/${scheduled.id}/pod-link`, undefined, 409));
      assert.equal(other.status, 409);
    });

    await t.test('a failed attempt records its reason and leaves the request APPROVED', async () => {
      const secretOf = link => link.url.split('/pod/')[1];
      const v = (await call('MANAGEMENT', 'POST', '/config/vehicles', {plate_number: 'TEST-FAIL', vehicle_type: 'VAN', max_load_kg: 100}, 201)).data;
      const request = await create('SALES', {requested_date: '2026-12-04'});
      await approve(request);
      const scheduled = (await call('LOGISTICS', 'POST', `/requests/${request.id}/schedule`,
        {vehicle_id: v.id, driver_id: users.DRIVER.id, scheduled_start: '2026-12-04T10:00:00+08:00', scheduled_end: '2026-12-04T12:00:00+08:00'}, 201)).data;
      const link = (await call('LOGISTICS', 'POST', `/schedules/${scheduled.id}/pod-link`, undefined, 201)).data;
      const secret = secretOf(link);
      const reason = (await db.query("SELECT id FROM delivery_failure_reasons WHERE code='WRONG_ADDRESS'")).rows[0];

      const failed = (await call(null, 'POST', `/pod/${secret}/submit`,
        {outcome: 'CANCELLED', failure_reason_id: reason.id, notes: 'Address not found'}, 200)).data;
      assert.equal(failed.schedule_status, 'CANCELLED');

      // The failure is preserved separately from the schedule.
      const record = (await db.query(`SELECT r.failure_reason_id, r.remarks, s.outcome
        FROM pod_failure_records r JOIN pod_submissions s ON s.id=r.pod_submission_id
        WHERE s.schedule_id=$1`, [scheduled.id])).rows[0];
      assert.equal(record.failure_reason_id, reason.id);
      assert.equal(record.outcome, 'CANCELLED');
      assert.equal(record.remarks, 'Address not found');

      // The request is still APPROVED, so the existing scheduling endpoint accepts a same-day retry.
      assert.equal((await db.query('SELECT status FROM delivery_requests WHERE id=$1', [request.id])).rows[0].status, 'APPROVED');
      const retry = (await call('LOGISTICS', 'POST', `/requests/${request.id}/schedule`,
                {vehicle_id: v.id, driver_id: users.DRIVER.id, scheduled_start: '2026-12-04T10:00:00+08:00', scheduled_end: '2026-12-04T12:00:00+08:00'}, 201)).data;
      assert.notEqual(retry.id, scheduled.id);
      assert.equal(retry.status, 'PLANNED');

      // Another-day rescheduling is the known gap: the existing endpoint refuses it.
      const anotherDay = await call('LOGISTICS', 'POST', `/requests/${request.id}/schedule`,
        {vehicle_id: v.id, driver_id: users.DRIVER.id, scheduled_start: '2026-12-05T10:00:00+08:00', scheduled_end: '2026-12-05T12:00:00+08:00'});
      assert.equal(anotherDay.status, 422);
      assert.match(JSON.stringify(anotherDay.data), /requested_date/);
    });

    await t.test('a used link cannot close another delivery', async () => {
      const secretOf = link => link.url.split('/pod/')[1];
      const v = (await call('MANAGEMENT', 'POST', '/config/vehicles', {plate_number: 'TEST-ISOLATE', vehicle_type: 'VAN', max_load_kg: 100}, 201)).data;
      const makeSchedule = async (date, start, end) => {
        const request = await create('SALES', {requested_date: date});
        await approve(request);
        return (await call('LOGISTICS', 'POST', `/requests/${request.id}/schedule`,
          {vehicle_id: v.id, driver_id: users.DRIVER.id, scheduled_start: start, scheduled_end: end}, 201)).data;
      };
      const first = await makeSchedule('2026-12-06', '2026-12-06T10:00:00+08:00', '2026-12-06T12:00:00+08:00');
      const second = await makeSchedule('2026-12-07', '2026-12-07T10:00:00+08:00', '2026-12-07T12:00:00+08:00');
      const linkA = (await call('LOGISTICS', 'POST', `/schedules/${first.id}/pod-link`, undefined, 201)).data;

      await call(null, 'POST', `/pod/${secretOf(linkA)}/submit`, {outcome: 'COMPLETED', recipient_name: 'UAT Receiver', recipient_phone: '012-3456789'}, 200);
      // The consumed link cannot be reused, and the second delivery is untouched.
      await call(null, 'POST', `/pod/${secretOf(linkA)}/submit`, {outcome: 'COMPLETED', recipient_name: 'UAT Receiver', recipient_phone: '012-3456789'}, 404);
      assert.equal((await db.query('SELECT status FROM delivery_schedules WHERE id=$1', [second.id])).rows[0].status, 'PLANNED');

      // Link B still works for its own delivery.
      const linkB = (await call('LOGISTICS', 'POST', `/schedules/${second.id}/pod-link`, undefined, 201)).data;
      await call(null, 'POST', `/pod/${secretOf(linkB)}/submit`, {outcome: 'COMPLETED', recipient_name: 'UAT Receiver', recipient_phone: '012-3456789'}, 200);
      assert.equal((await db.query('SELECT status FROM delivery_schedules WHERE id=$1', [second.id])).rows[0].status, 'COMPLETED');
    });


    await t.test('phone migration preserves 006/008 data, rejects conflicts and provides one live store',async()=>{
      const phoneSchema=`${schema}_phones`;
      await pool.query(`CREATE SCHEMA ${phoneSchema}`);
      const phoneDb=new pg.Pool({...pool.options,password:pool.options.password,options:`-c search_path=${phoneSchema}`});
      try {
        for(const file of (await readdir(migrations)).filter(f=>/^\d{3}_.+\.sql$/.test(f) && !f.startsWith('012_')).sort()) await phoneDb.query(await readFile(new URL(file,migrations),'utf8'));
        const drivers=(await phoneDb.query("INSERT INTO app_users(full_name,email,role) VALUES ('A','a@phone.invalid','DRIVER'),('B','b@phone.invalid','DRIVER'),('C','c@phone.invalid','DRIVER') RETURNING id")).rows;
        const [a,b,c]=drivers.map(d=>d.id);
        await phoneDb.query("INSERT INTO driver_contacts(driver_id,phone_country_code,phone_number) VALUES($1,'+60','123456789'),($2,'+65','81234567')",[a,b]);
        await phoneDb.query("INSERT INTO driver_contact_details(driver_user_id,phone_number,updated_by) VALUES($1,'+60123456780',$1),($2,'+447911123456',$1)",[a,c]);
        const sql=await readFile(new URL('012_unify_driver_contacts.sql',migrations),'utf8');
        const client=await phoneDb.connect();
        try {
          await client.query('BEGIN');
          await assert.rejects(client.query(sql),/Conflicting driver phone numbers/);
          await client.query('ROLLBACK');
        } finally { client.release(); }
        assert.equal((await phoneDb.query('SELECT phone_number FROM driver_contact_details WHERE driver_user_id=$1',[a])).rows[0].phone_number,'+60123456780');
        await phoneDb.query("UPDATE driver_contact_details SET phone_number='+60123456789' WHERE driver_user_id=$1",[a]);
        await phoneDb.query(sql);
        assert.deepEqual((await phoneDb.query('SELECT phone_e164 FROM driver_contacts ORDER BY driver_id')).rows.map(r=>r.phone_e164),['+60123456789','+6581234567','+447911123456']);
        await phoneDb.query("UPDATE driver_contacts SET phone_e164='+60199876543' WHERE driver_id=$1",[a]);
        assert.equal((await phoneDb.query('SELECT phone_country_code FROM driver_contacts WHERE driver_id=$1',[a])).rows[0].phone_country_code,null);
        await phoneDb.query("UPDATE driver_contacts SET phone_country_code='+60',phone_number='123456789' WHERE driver_id=$1",[b]);
        assert.equal((await phoneDb.query('SELECT phone_e164 FROM driver_contacts WHERE driver_id=$1',[b])).rows[0].phone_e164,'+60123456789');
        await assert.rejects(phoneDb.query("UPDATE driver_contact_details SET phone_number='+60123456789' WHERE driver_user_id=$1",[c]),/historical archive/);
      } finally { await phoneDb.end(); }
    });

    await t.test('shared-trip POD preserves completed capacity, releases failed stops and enforces link validation',async()=>{
      const day='2031-03-03';
      const vehicle=(await call('LOGISTICS','POST','/config/vehicles',{plate_number:'POD-SHARED',vehicle_type:'VAN',max_load_kg:100},201)).data;
      const trip=(await call('LOGISTICS','POST','/trips',{date:day,run:'MORNING',delivery_zone:'Local',vehicle_id:vehicle.id,driver_id:users.DRIVER.id,max_stops:2,scheduled_end:`${day}T12:00:00+08:00`},201)).data;
      async function assign(weight) {
        const request=await create('SALES',{requested_date:day,delivery_zone:'Local',shipment_weight_kg:weight}); await approve(request);
        return (await call('LOGISTICS','POST',`/requests/${request.id}/trip`,{trip_id:trip.id},201)).data;
      }
      const first=await assign(30), second=await assign(20);
      const link=async schedule=>(await call('LOGISTICS','POST',`/schedules/${schedule.id}/pod-link`,undefined,201)).data.url.split('/pod/')[1];
      const one=await link(first),two=await link(second);
      const reason=(await db.query("SELECT id FROM delivery_failure_reasons WHERE code='OTHER'")).rows[0].id;
      for(const body of [{outcome:'COMPLETED',latitude:3},{outcome:'COMPLETED',latitude:'3',longitude:101},{outcome:'COMPLETED',latitude:91,longitude:101},{outcome:'COMPLETED',role:'ADMIN'},{outcome:'CANCELLED',failure_reason_id:reason}]) await call(null,'POST',`/pod/${two}/submit`,body,400);
      await db.query('UPDATE delivery_failure_reasons SET is_active=FALSE WHERE id=$1',[reason]);
      await call(null,'POST',`/pod/${two}/submit`,{outcome:'CANCELLED',failure_reason_id:reason,notes:'test'},400);
      await db.query('UPDATE delivery_failure_reasons SET is_active=TRUE WHERE id=$1',[reason]);
      const results=await Promise.all([call(null,'POST',`/pod/${one}/submit`,{outcome:'COMPLETED',recipient_name:'UAT Receiver',recipient_phone:'012-3456789'}),call(null,'POST',`/pod/${one}/submit`,{outcome:'COMPLETED',recipient_name:'UAT Receiver',recipient_phone:'012-3456789'})]);
      assert.deepEqual(results.map(r=>r.status).sort(),[200,404]);
      await call(null,'POST',`/pod/${two}/submit`,{outcome:'CANCELLED',failure_reason_id:reason,notes:'Customer absent'},200);
      const capacity=(await call('SALES','GET',`/availability?date=${day}&zone=Local`,undefined,200)).data.runs[0].trips.find(t=>t.id===trip.id);
      assert.equal(capacity.remaining_kg,70);assert.equal(capacity.remaining_stops,1);
      const retry=(await call('LOGISTICS','POST',`/requests/${second.delivery_request_id}/trip`,{trip_id:trip.id},201)).data;
      const stale=await link(retry);
      const blocker=await db.connect();
      try {
        await blocker.query('BEGIN');await blocker.query('SELECT pg_advisory_xact_lock(7512403)');
                   const pending=call(null,'POST',`/pod/${stale}/submit`,{outcome: 'COMPLETED', recipient_name: 'UAT Receiver', recipient_phone: '012-3456789'});
        await blocker.query('UPDATE pod_links SET revoked_at=NOW() WHERE schedule_id=$1 AND used_at IS NULL AND revoked_at IS NULL',[retry.id]);
        await blocker.query('COMMIT');
        assert.equal((await pending).status,404);
      } finally {await blocker.query('ROLLBACK');blocker.release();}
      const next=await link(retry);
      await call('LOGISTICS','POST',`/schedules/${retry.id}/undo`,{reason:'Mistaken assignment'},200);
            await call(null,'GET',`/api/pod/${next}`,undefined,404);
      await call(null,'POST',`/pod/${next}/submit`,{outcome:'COMPLETED'},404);
    });
      
    await t.test('Glocomp catalog maps destinations server-side and snapshots package/provider details',async()=>{
      await call(null,'GET','/business-details',undefined,401);
      await call('DRIVER','GET','/business-details',undefined,403);
      const catalog=(await call('SALES','GET','/business-details',undefined,200)).data;
      assert.equal(catalog.regions.length,18);assert.equal(catalog.services.length,12);assert.equal(catalog.localities.length,14);
      for(const [region,zone] of [['Selangor','Local'],['Johor','South'],['Penang','North'],['Pahang','East Coast'],['Sabah',"East M'sia"],['Labuan',"East M'sia"]]) {
        const request=await create('SALES',{destination_region:region,delivery_zone:'CLIENT_OVERRIDE'});
        assert.equal((await get(request)).request.delivery_zone,zone);
      }
      await call('SALES','POST','/requests',{...input,destination_region:'Invented'},422);
      await call('SALES','POST','/requests',{...input,destination_region:'International'},422);
      const packages=[{unit:'BX',quantity:3,gross_weight_kg:10,net_weight_kg:9,length_cm:50,width_cm:40,height_cm:30},{unit:'CTN',quantity:2,gross_weight_kg:0.1}];
      const request=await create('SALES',{destination_region:'International',destination_country:'Singapore',delivery_locality:'Test district',transport_service_code:'INTL_FEDEX',shipment_weight_kg:30.2,packages});
      const detail=await get(request);assert.equal(detail.request.shipment_weight_kg,'30.20');
      assert.deepEqual(detail.request.packages,packages);assert.equal(detail.request.transport_service_snapshot.provider_name,'FedEX');
      assert.deepEqual(detail.approval_instance.request_snapshot.packages,packages);
      await db.query("UPDATE transport_services SET provider_name='Test rename',is_active=FALSE WHERE code='INTL_FEDEX'");
      assert.equal((await get(request)).request.transport_service_snapshot.provider_name,'FedEX');
      await call('SALES','POST','/requests',{...input,transport_service_code:'INTL_FEDEX'},422);
      await call('SALES','POST','/requests',{...input,transport_service_code:'FAKE'},422);
      await call('SALES','POST','/requests',{...input,packages},400);
      const result=await call('SALES','POST',`/requests/${request.id}/correct`,{approval_instance_id:detail.approval_instance.id,reason:'Use own transport instead',request:{...input,destination_region:'Selangor',transport_service_code:'OWN',packages,shipment_weight_kg:30.2}},200);
      assert.equal(result.data.request.delivery_zone,'Local');
      assert.equal((await get(request)).previous_approvals[0].request_snapshot.transport_service_snapshot.provider_name,'FedEX');
    });

    await t.test('private business-resource import is authorized, repeatable and keeps vehicle load unconfirmed',async()=>{
      const data={drivers:[{full_name:'Source Driver',preferred_name:'Source',email:'source.driver@test.invalid',phone_number:'012-3456789'}],vehicles:[{plate_number:'TEST SRC 1',description:'1 Ton'}]};
      await assert.rejects(importBusinessResources(db,users.SALES,data),/Management/);
      const first=await importBusinessResources(db,users.MANAGEMENT,data);assert.equal(first.drivers_added,1);assert.equal(first.vehicles_added,1);
      const second=await importBusinessResources(db,users.MANAGEMENT,data);assert.equal(second.drivers_added,0);assert.equal(second.drivers_unchanged,1);assert.equal(second.vehicles_added,0);
      const sourceDriver=(await db.query("SELECT * FROM app_users WHERE email='source.driver@test.invalid'")).rows[0];
      assert.equal(sourceDriver.role,'DRIVER');assert.equal(sourceDriver.preferred_name,'Source');
      assert.equal(Number((await db.query('SELECT count(*) FROM api_access_tokens WHERE user_id=$1',[sourceDriver.id])).rows[0].count),0);
      const conflicting=await importBusinessResources(db,users.MANAGEMENT,{...data,drivers:[{...data.drivers[0],phone_number:'019-7654321'}]});assert.equal(conflicting.conflicts.length,1);
      const vehicle=(await db.query("SELECT * FROM vehicles WHERE plate_number='TESTSRC1'")).rows[0];
      assert.equal(vehicle.max_load_kg,null);assert.equal(vehicle.capacity_confirmed,false);
      const request=await create('SALES',{requested_date:'2032-01-01',delivery_zone:'Local'});await approve(request);
      await call('LOGISTICS','POST',`/requests/${request.id}/schedule`,{vehicle_id:vehicle.id,scheduled_start:'2032-01-01T10:00:00+08:00',scheduled_end:'2032-01-01T12:00:00+08:00'},422);
      await call('LOGISTICS','POST','/trips',{vehicle_id:vehicle.id,driver_id:sourceDriver.id,date:'2032-01-01',run:'MORNING',delivery_zone:'Local',max_stops:2,scheduled_end:'2032-01-01T12:00:00+08:00'},422);
      await call('LOGISTICS','PUT',`/config/vehicles/${vehicle.id}`,{plate_number:vehicle.plate_number,vehicle_type:vehicle.vehicle_type,max_load_kg:100},200);
      assert.equal((await db.query('SELECT capacity_confirmed FROM vehicles WHERE id=$1',[vehicle.id])).rows[0].capacity_confirmed,true);
      await importBusinessResources(db,users.MANAGEMENT,data);
      assert.equal((await db.query('SELECT capacity_confirmed FROM vehicles WHERE id=$1',[vehicle.id])).rows[0].capacity_confirmed,true);
    });

    await t.test('business-detail configuration requires Management/Admin and preserves historical snapshots',async()=>{
      for(const role of ['SALES','LOGISTICS','DRIVER']) {
        await call(role,'GET','/config/business-details',undefined,403);
        await call(role,'PUT','/config/business-details/regions/Selangor',{delivery_zone:'Fake',is_active:true},403);
      }
      await call('MANAGEMENT','PUT','/config/business-details/regions/Selangor',{delivery_zone:'Changed Local',is_active:'true'},400);
      await call('MANAGEMENT','PUT','/config/business-details/regions/Selangor',{delivery_zone:'Changed Local',is_active:true,role:'ADMIN'},400);
      const original=await create('SALES',{destination_region:'Selangor'});
      await call('MANAGEMENT','PUT','/config/business-details/regions/Selangor',{delivery_zone:'Changed Local',is_active:true},200);
      assert.equal((await get(original)).request.delivery_zone,'Local');
      const changed=await create('SALES',{destination_region:'Selangor'});assert.equal(changed.delivery_zone,'Changed Local');
      await call('ADMIN','PUT','/config/business-details/regions/Selangor',{delivery_zone:'Changed Local',is_active:false},200);
      await call('SALES','POST','/requests',{...input,destination_region:'Selangor'},422);
      const publicCatalog=(await call('SALES','GET','/business-details',undefined,200)).data;
      assert.equal(publicCatalog.regions.some(r=>r.name==='Selangor'),false);
      const adminCatalog=(await call('ADMIN','GET','/config/business-details',undefined,200)).data;
      assert.equal(adminCatalog.regions.some(r=>r.name==='Selangor'),true);
      await call('ADMIN','PUT','/config/business-details/services/OWN',{category:'Local transportation',provider_name:'Own',company_name:'Glocomp own transport',is_active:false},200);
      await call('SALES','POST','/requests',{...input,transport_service_code:'OWN'},422);
      assert.equal(Number((await db.query("SELECT count(*) FROM configuration_audit_records WHERE entity_type IN ('business_regions','business_services')")).rows[0].count),3);
    });

    await t.test('all driver contact paths use the live 012 table and leave the archive unchanged',async()=>{
      // 006/012 live on the driver branch. Build its contact table, then execute
      // the actual 012 SQL fixture, including normalization and archive triggers.
      const migratedStore=await driverContactStore(db);
      if(migratedStore.table!=='driver_contacts') {
      await db.query(`CREATE TABLE IF NOT EXISTS driver_contacts(driver_id BIGINT PRIMARY KEY REFERENCES app_users(id),
        phone_country_code VARCHAR(5) NOT NULL,phone_number VARCHAR(20) NOT NULL,
        updated_by BIGINT REFERENCES app_users(id),created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
      await db.query(await readFile(new URL('fixtures/012_unify_driver_contacts.sql',import.meta.url),'utf8'));
      }
      const archiveBefore=JSON.stringify((await db.query('SELECT * FROM driver_contact_details ORDER BY driver_user_id')).rows);
      const data={drivers:[{full_name:'Canonical Driver',preferred_name:'Canonical',email:'canonical.driver@test.invalid',phone_number:'012-3456789'}],vehicles:[]};
      const imported=await importBusinessResources(db,users.MANAGEMENT,data);assert.equal(imported.drivers_added,1);
      const driver=(await db.query("SELECT * FROM app_users WHERE email='canonical.driver@test.invalid'")).rows[0];
      assert.equal((await db.query('SELECT phone_e164 FROM driver_contacts WHERE driver_id=$1',[driver.id])).rows[0].phone_e164,'+60123456789');
      assert.equal((await db.query('SELECT 1 FROM driver_contact_details WHERE driver_user_id=$1',[driver.id])).rowCount,0);
      const repeated=await importBusinessResources(db,users.MANAGEMENT,data);assert.equal(repeated.drivers_unchanged,1);
      const list=async()=> (await call('LOGISTICS','GET','/config/drivers',undefined,200)).data;
      const directory=async()=> (await call('LOGISTICS','GET','/drivers',undefined,200)).data;
      assert.equal((await list()).find(d=>d.id===driver.id).phone_number,'+60123456789');
      assert.equal((await list()).find(d=>d.id===driver.id).preferred_name,'Canonical');
      assert.equal((await directory()).find(d=>d.id===driver.id).phone_number,'+60123456789');
      assert.equal((await directory()).find(d=>d.id===driver.id).preferred_name,'Canonical');

      const created=(await call('LOGISTICS','POST','/config/drivers',{full_name:'Post-012 Driver',email:'post012@test.invalid',phone_number:'019-7654321'},201)).data;
      assert.equal((await db.query('SELECT phone_e164 FROM driver_contacts WHERE driver_id=$1',[created.id])).rows[0].phone_e164,'+60197654321');
      await call('MANAGEMENT','PUT',`/config/drivers/${created.id}`,{full_name:created.full_name,email:created.email,phone_number:'018-7654321'},200);
      assert.equal((await directory()).find(d=>d.id===created.id).phone_number,'+60187654321');
      await call('ADMIN','PATCH',`/config/drivers/${created.id}/status`,{is_active:false,reason:'Compatibility test'},200);
      assert.equal((await directory()).some(d=>d.id===created.id),false);
      assert.equal((await list()).find(d=>d.id===created.id).phone_number,'+60187654321');

      // A migrated driver has a stale archived phone after edits. No read or
      // audit path may silently use that historical value instead of the live one.
      const migrated=(await db.query("SELECT * FROM app_users WHERE email='source.driver@test.invalid'")).rows[0];
      await call('LOGISTICS','PUT',`/config/drivers/${migrated.id}`,{full_name:migrated.full_name,email:migrated.email,phone_number:'017-7654321'},200);
      assert.equal((await list()).find(d=>d.id===migrated.id).phone_number,'+60177654321');
      assert.equal((await directory()).find(d=>d.id===migrated.id).phone_number,'+60177654321');
      await call('MANAGEMENT','PUT',`/config/drivers/${migrated.id}`,{full_name:migrated.full_name,email:migrated.email,phone_number:'016-7654321'},200);
      const latestAudit=(await db.query("SELECT * FROM configuration_audit_records WHERE entity_type='driver' AND entity_id=$1 ORDER BY id DESC LIMIT 1",[migrated.id])).rows[0];
      assert.equal(latestAudit.before_value.phone_number,'+60177654321');
      assert.equal(latestAudit.after_value.phone_number,'+60167654321');
      const statusAudit=(await db.query("SELECT * FROM configuration_audit_records WHERE entity_type='driver' AND entity_id=$1 ORDER BY id DESC LIMIT 1",[created.id])).rows[0];
      assert.equal(statusAudit.before_value.phone_number,'+60187654321');
      assert.equal(statusAudit.after_value.phone_number,'+60187654321');
      assert.equal(JSON.stringify((await db.query('SELECT * FROM driver_contact_details ORDER BY driver_user_id')).rows),archiveBefore);
      await assert.rejects(db.query('UPDATE driver_contact_details SET phone_number=phone_number'),/historical archive/);
    });

    await t.test('POD media uploads validate bytes, enforce limits and do not consume the link', async () => {
      const secretOf = link => link.url.split('/pod/')[1];
      const v = (await call('MANAGEMENT', 'POST', '/config/vehicles', {plate_number: 'TEST-MEDIA', vehicle_type: 'VAN', max_load_kg: 100}, 201)).data;
      const request = await create('SALES', {requested_date: '2027-01-04'});
      await approve(request);
      const scheduled = (await call('LOGISTICS', 'POST', `/requests/${request.id}/schedule`,
        {vehicle_id: v.id, driver_id: users.DRIVER.id, scheduled_start: '2027-01-04T10:00:00+08:00', scheduled_end: '2027-01-04T12:00:00+08:00'}, 201)).data;
      const link = (await call('LOGISTICS', 'POST', `/schedules/${scheduled.id}/pod-link`, undefined, 201)).data;
      const secret = secretOf(link);

      const post = async (path, bytes, expected) => {
        const response = await fetch(`${url}/pod/${secret}/${path}`, {method: 'POST', headers: {'Content-Type': 'application/octet-stream'}, body: bytes});
        const json = await response.json();
        if (expected) assert.equal(response.status, expected, `${path}: ${JSON.stringify(json)}`);
        return {status: response.status, data: json};
      };

      const jpeg = Buffer.concat([Buffer.from([0xff,0xd8,0xff,0xe0]), Buffer.alloc(2048, 1)]);
      const png  = Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]), Buffer.alloc(1024, 2)]);
      const mp4  = Buffer.concat([Buffer.from([0,0,0,0x18]), Buffer.from('ftypisom'), Buffer.alloc(4096, 3)]);

      const photo = (await post('photos', jpeg, 201)).data;
      assert.equal(photo.media_kind, 'PHOTO');
      assert.equal(photo.mime_type, 'image/jpeg');
      assert.equal((await post('photos', png, 201)).data.mime_type, 'image/png');
      assert.equal((await post('videos', mp4, 201)).data.media_kind, 'VIDEO');

      // The bytes decide the type, not the path or the filename.
      assert.equal((await post('videos', jpeg, 201)).data.media_kind, 'PHOTO');
      // A ZIP renamed .jpg is refused, and an empty body with it.
      await post('photos', Buffer.from([0x50,0x4b,0x03,0x04, ...Buffer.alloc(512, 0)]), 415);
      await post('photos', Buffer.alloc(0), 400);

      // The sixth photo is refused, and the third video with it.
      await post('photos', jpeg, 201);
      await post('photos', jpeg, 201);
      await post('photos', jpeg, 409);
      await post('videos', mp4, 201);
      await post('videos', mp4, 409);

      // Uploads never consume the link: it is spent only on final submission.
      assert.equal((await resolveLink(db, secret)).schedule_id, scheduled.id);
      const rows = (await db.query('SELECT media_kind, count(*)::int AS n FROM pod_photos WHERE schedule_id=$1 GROUP BY media_kind ORDER BY media_kind', [scheduled.id])).rows;
      assert.deepEqual(rows, [{media_kind: 'PHOTO', n: 5}, {media_kind: 'VIDEO', n: 2}]);

      // Submitting binds every uploaded file to the closed attempt and spends the link.
      await call(null, 'POST', `/pod/${secret}/submit`, {outcome: 'COMPLETED', recipient_name: 'UAT Receiver', recipient_phone: '012-3456789'}, 200);
      const bound = (await db.query('SELECT count(*)::int AS n FROM pod_photos WHERE schedule_id=$1 AND pod_submission_id IS NOT NULL', [scheduled.id])).rows[0].n;
      assert.equal(bound, 7);
      assert.equal(await resolveLink(db, secret), null);
      // A closed attempt accepts no more media.
      await post('photos', jpeg, 404);
    });

        await t.test('POD media is viewable only by staff, through the API, without exposing storage keys', async () => {
      const secretOf = link => link.url.split('/pod/')[1];
      const v = (await call('MANAGEMENT', 'POST', '/config/vehicles', {plate_number: 'TEST-VIEW', vehicle_type: 'VAN', max_load_kg: 100}, 201)).data;
      const request = await create('SALES', {requested_date: '2027-01-07'});
      await approve(request);
      const scheduled = (await call('LOGISTICS', 'POST', `/requests/${request.id}/schedule`,
        {vehicle_id: v.id, driver_id: users.DRIVER.id, scheduled_start: '2027-01-07T10:00:00+08:00', scheduled_end: '2027-01-07T12:00:00+08:00'}, 201)).data;
      const link = (await call('LOGISTICS', 'POST', `/schedules/${scheduled.id}/pod-link`, undefined, 201)).data;
      const jpeg = Buffer.concat([Buffer.from([0xff,0xd8,0xff,0xe0]), Buffer.alloc(512, 9)]);
      const uploaded = await (await fetch(`${url}/pod/${secretOf(link)}/photos`, {method: 'POST', headers: {'Content-Type': 'application/octet-stream'}, body: jpeg})).json();

      // The list shows metadata only. The internal storage key never leaves the server.
      const list = (await call('LOGISTICS', 'GET', `/schedules/${scheduled.id}/media`, undefined, 200)).data;
      assert.equal(list.length, 1);
      assert.equal(list[0].id, uploaded.id);
      assert.ok(!('storage_ref' in list[0]), 'storage key leaked');

      // Staff receive the exact bytes with the stored type.
      const view = async role => fetch(`${url}/pod-media/${uploaded.id}`, {headers: role ? {Authorization: `Bearer ${tokens[role]}`} : {}});
      const ok = await view('MANAGEMENT');
      assert.equal(ok.status, 200);
      assert.equal(ok.headers.get('content-type'), 'image/jpeg');
      assert.ok(Buffer.from(await ok.arrayBuffer()).equals(jpeg));

      // Drivers, requesters and anonymous callers cannot view or list media.
      for (const role of ['DRIVER', 'SALES']) {
        assert.equal((await view(role)).status, 403);
        await call(role, 'GET', `/schedules/${scheduled.id}/media`, undefined, 403);
      }
      assert.equal((await view(null)).status, 401);
      assert.equal((await view('LOGISTICS')).status, 200);
      await call('LOGISTICS', 'GET', '/pod-media/999999999', undefined, 404);
    });


  } catch (error) {
    console.error('Integration failure:', error.message);
    if (error.stderr) console.error(error.stderr.toString());
    throw error;
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    if (db) await db.end();
    await pool.end();
  }
});

function configBody(config) {
  return {name: config.name, description: config.description, conditions: config.conditions, priority: config.priority, is_active: config.is_active,
    steps: config.steps.map(({step_order, approver_role, is_required}) => ({step_order, approver_role, is_required}))};
}
