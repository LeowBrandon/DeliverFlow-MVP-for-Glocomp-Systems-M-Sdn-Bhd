import {requestFixture} from './helpers/projectFixture.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import pg from 'pg';
import pool from '../src/config/db.js';
import { createApp } from '../server.js';
import { hashToken } from '../src/auth.js';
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
    await db.query(await readFile(new URL('../../database/seeds/001_demo_approval_workflows.sql', import.meta.url), 'utf8'));
    // Legacy-flow regression fixtures: new-request requirements have their own batch suite.
  await db.query('ALTER TABLE delivery_requests ALTER COLUMN requires_batch_plan SET DEFAULT FALSE');
  // Existing scheduling regressions exercise pre-039 approval requirements.
  await db.query('ALTER TABLE delivery_requests ALTER COLUMN requires_project_cost_approval SET DEFAULT FALSE');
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
    const input = {so_number:'UAT-SO-001',customer_contact_phone:'+60000000000',customer_name: 'UAT', delivery_address: 'Kuala Lumpur', delivery_type: 'NORMAL', requested_date: '2026-11-01', preferred_run: 'MORNING', shipment_weight_kg: 10};
    // Most scenarios start after Logistics has recorded packaging. Scenarios
    // for the new handoff below submit directly to exercise the empty state.
    const create = async (role = 'SALES', patch = {}) => {
      let saved=(await call(role, 'POST', '/requests', requestFixture({...input, ...patch}), 201)).data;
      saved=(await call('LOGISTICS','PUT',`/requests/${saved.request.id}/priority`,{priority:'NORMAL',urgency:'NORMAL',approval_instance_id:saved.approval_instance.id,reason:'Synthetic test review'},200)).data;
      if ((await db.query("SELECT 1 FROM delivery_approval_instance_steps WHERE approval_instance_id=$1 AND approver_role='LOGISTICS' AND status IN ('READY','WAITING')",[saved.approval_instance.id])).rowCount) {
        await call('LOGISTICS','PUT',`/requests/${saved.request.id}/packaging`,{packages:[{unit:'BX',quantity:1,gross_weight_kg:10}],expected_packages:[],approval_instance_id:saved.approval_instance.id},200);
      }
      return saved.request;
    };
    const get = async (request, role = 'LOGISTICS') => (await call(role, 'GET', `/requests/${request.id}`, undefined, 200)).data;
    const approve = async request => {
      const initial=await get(request);if(initial.request.priority_review_required) await call('LOGISTICS','PUT',`/requests/${request.id}/priority`,{priority:initial.request.priority,urgency:initial.request.urgency,approval_instance_id:initial.approval_instance.id,reason:'Synthetic test review'},200);
      for (let i = 0; i < 10; i++) {
        const view = await get(request);
        const ready = view.steps.find(s => s.status === 'READY');
        if (!ready) {assert.equal(view.request.status, 'APPROVED'); return;}
        await call(ready.approver_role, 'POST', `/requests/${request.id}/approvals/${ready.id}`, {decision: 'APPROVED'}, 200);
      }
      assert.fail('Approval did not terminate');
    };
    async function releaseApproved(schedule,reason) {
      const current=(await db.query('SELECT resource_revision FROM delivery_schedules WHERE id=$1',[schedule.id])).rows[0];
      const change=(await call('LOGISTICS','POST',`/schedules/${schedule.id}/change-requests`,{reason,proposed_plan:'Synthetic approved replacement arrangement',expected_revision:current.resource_revision},201)).data;
      await call('MANAGEMENT','POST',`/schedule-changes/${change.id}/decision`,{decision:'APPROVED',remarks:'Synthetic Management approval'},200);
    }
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
    await t.test('Logistics maintains audited weekly driver hours with stale-write protection', async () => {
      const driver = users.DRIVER.id;
      const path = `/config/drivers/${driver}/working-hours`;
      const hours = [{day: 5, start: '08:30', end: '16:00'}, {day: 1, start: '09:00', end: '17:00'}];
      const payload = {working_hours: hours, expected_working_hours: null};
      await call(null,'PUT',path,payload,401);
      for (const role of ['SALES','MANAGEMENT','ADMIN','DRIVER']) await call(role,'PUT',path,payload,403);
      await call('LOGISTICS','PUT',`/config/drivers/${users.SALES.id}/working-hours`,payload,404);
      for (const invalid of [[hours[0], hours[0]], [{day:0,start:'09:00',end:'17:00'}],
        [{day:1,start:'22:00',end:'06:00'}], [{day:1,start:'09:00',end:'24:00'}]]) {
        await call('LOGISTICS','PUT',path,{...payload,working_hours:invalid},400);
      }
      const first = (await call('LOGISTICS','PUT',path,payload,200)).data;
      assert.deepEqual(first.working_hours,[hours[1],hours[0]]);
      const listed = (await call('MANAGEMENT','GET','/config/drivers',undefined,200)).data;
      assert.deepEqual(listed.find(row=>row.id===driver).driver_working_hours,first.working_hours);
      await call('LOGISTICS','PUT',path,payload,409);
      await call('LOGISTICS','PUT',path,{working_hours:hours,expected_working_hours:hours},200);
      await call('LOGISTICS','PUT',path,{working_hours:[],expected_working_hours:hours},200);
      await call('LOGISTICS','PUT',path,{working_hours:null,expected_working_hours:[]},200);
      const audits = (await db.query("SELECT actor_id,before_value,after_value FROM configuration_audit_records WHERE entity_type='driver_working_hours' ORDER BY id")).rows;
      assert.equal(audits.length,3);
      assert.equal(audits[0].actor_id,users.LOGISTICS.id);
      assert.deepEqual(audits[0].before_value,{working_hours:null});
      assert.deepEqual(audits[1].after_value,{working_hours:[]});
      assert.deepEqual(audits[2].after_value,{working_hours:null});
    });
    await t.test('missing trusted pricing fails closed without partial inserts', async () => {
      await call('SALES', 'POST', '/requests', input, 422);
      assert.equal((await db.query('SELECT count(*) FROM delivery_requests')).rows[0].count, '0');
      for (const type of ['NORMAL', 'PROJECT']) await call('MANAGEMENT', 'PUT', `/config/pricing/${type}`, {base_cost_rm: 300, per_kg_rm: 0}, 200);
    });
    await t.test('R015 requires contact phones for all requester teams and corrections without changing legacy records', async () => {
      const snapshot=async()=>{
        const result={};
        for(const table of ['delivery_requests','delivery_approval_instances','delivery_approval_instance_steps','configuration_audit_records']) {
          result[table]=(await db.query(`SELECT count(*) FROM ${table}`)).rows[0].count;
        }
        return result;
      };
      const before=await snapshot();
      for(const role of ['SALES','PROCUREMENT','PRODUCT']) for(const delivery_type of ['NORMAL','PROJECT']) {
        for(const customer_contact_phone of [undefined,null,'','   ']) {
          const response=await call(role,'POST','/requests',{...input,delivery_type,customer_contact_phone},400);
          assert.match(response.data.error,/Contact phone/);
        }
      }
      assert.deepEqual(await snapshot(),before);
      const saved=(await call('SALES','POST','/requests',{...input,customer_contact_phone:' 03-1234 5678 '},201)).data;
      assert.equal(saved.request.customer_contact_phone,'03-1234 5678');
      // Historical rows may be incomplete; reading them must not invent a number.
      await db.query('UPDATE delivery_requests SET customer_contact_phone=NULL WHERE id=$1',[saved.request.id]);
      const legacy=await get(saved.request,'SALES');
      assert.equal(legacy.request.customer_contact_phone,null);
      const correction={approval_instance_id:legacy.approval_instance.id,reason:'Confirm customer contact'};
      for(const role of ['SALES','LOGISTICS']) {
        for(const customer_contact_phone of [undefined,null,'','   ']) {
          await call(role,'POST',`/requests/${saved.request.id}/correct`,{...correction,request:{...input,customer_contact_phone}},400);
        }
      }
      assert.deepEqual(await get(saved.request,'SALES'),legacy);
      const fixed=(await call('SALES','POST',`/requests/${saved.request.id}/correct`,{...correction,request:{...input,customer_contact_phone:' +65 6123 4567 '}},200)).data;
      assert.equal(fixed.request.customer_contact_phone,'+65 6123 4567');
    });
    await t.test('Logistics owns packaging; estimate, approvals, concurrency and audit remain separate', async () => {
      const packages=[{unit:'BX',quantity:2,gross_weight_kg:20,net_weight_kg:18,length_cm:50,width_cm:40,height_cm:30}];
      for (const role of ['SALES','PROCUREMENT','PRODUCT']) {
        await call(role,'POST','/requests',{...input,packages},400);
      }
      const saved=(await call('SALES','POST','/requests',input,201)).data;
      const request=saved.request, path=`/requests/${request.id}/packaging`;
      const original=await get(request);
      assert.deepEqual(original.request.packages,[]);
      await call('LOGISTICS','POST',`/requests/${request.id}/approvals/${original.steps[0].id}`,{decision:'APPROVED'},422);
      const body={packages,expected_packages:[],approval_instance_id:original.approval_instance.id};
      await call(null,'PUT',path,body,401);
      for (const role of ['SALES','PROCUREMENT','PRODUCT','MANAGEMENT','ADMIN','DRIVER']) await call(role,'PUT',path,body,403);
      for (const patch of [{packages:null},{packages:[{...packages[0],quantity:0}]},{packages:[{...packages[0],net_weight_kg:21}]},{packages:[{...packages[0],height_cm:null}]},{shipment_weight_kg:40},{role:'LOGISTICS'}]) await call('LOGISTICS','PUT',path,{...body,...patch},400);
      await call('LOGISTICS','PUT',path,{...body,approval_instance_id:'999999'},409);
      const results=await Promise.all([packages,[{...packages[0],quantity:3}]].map(rows=>call('LOGISTICS','PUT',path,{...body,packages:rows})));
      assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
      let view=await get(request,'SALES');
      assert.equal(view.request.shipment_weight_kg,'10.00');
      assert.equal(view.request.estimated_cost_rm,original.request.estimated_cost_rm);
      assert.deepEqual(view.approval_instance,original.approval_instance);
      assert.deepEqual(view.steps,original.steps);
      assert.equal(view.changes.filter(c=>c.entity_type==='request_packaging').length,1);
      assert.equal(view.changes[0].actor_id,users.LOGISTICS.id);
      assert.deepEqual(view.changes[0].before_value.packages,[]);
      assert.deepEqual(view.changes[0].after_value.packages,view.request.packages);
      await call('LOGISTICS','PUT',path,body,409);
      await call('LOGISTICS','PUT',path,{...body,expected_packages:view.request.packages,packages:[]},200);
      await call('LOGISTICS','POST',`/requests/${request.id}/approvals/${original.steps[0].id}`,{decision:'APPROVED'},422);
      await call('LOGISTICS','PUT',path,body,200);
      await approve(request);
      await call('LOGISTICS','PUT',path,{...body,expected_packages:packages},409);
      view=await get(request);
      await call('SALES','POST',`/requests/${request.id}/correct`,{request:{...input,shipment_weight_kg:15,packages:[]},reason:'Cannot erase packaging',approval_instance_id:view.approval_instance.id},400);
      await call('SALES','POST',`/requests/${request.id}/correct`,{request:{...input,shipment_weight_kg:15},reason:'Revise estimate',approval_instance_id:view.approval_instance.id},200);
      const corrected=await get(request);
      assert.equal(corrected.request.shipment_weight_kg,'15.00');
      assert.deepEqual(corrected.request.packages,packages);
      await call('LOGISTICS','PUT',path,{...body,expected_packages:packages},409);
      // A rejection remains possible without inventing packaging information.
      const rejected=(await call('PRODUCT','POST','/requests',input,201)).data;
      const rejectView=await get(rejected.request);
      await call('LOGISTICS','POST',`/requests/${rejected.request.id}/approvals/${rejectView.steps[0].id}`,{decision:'REJECTED',remarks:'Insufficient details'},200);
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
      await call('SALES', 'POST', '/requests', requestFixture({...input, delivery_type: 'PROJECT'}), 422);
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
      await call('SALES','POST','/requests',{...input,urgency:'URGENT'},400);
      const request=await create();
      // A pre-R015 record may lack a phone; policies must still guard its urgent review.
      await db.query('UPDATE delivery_requests SET customer_contact_phone=NULL WHERE id=$1',[request.id]);
      const review=async(expected)=>{const v=await get(request);return call('LOGISTICS','PUT',`/requests/${request.id}/priority`,{priority:'NORMAL',urgency:'URGENT',approval_instance_id:v.approval_instance.id,reason:'Urgent policy test'},expected)};
      await review(422);
      const phone=await create('SALES',{customer_contact_phone:'0123456789'}),view=await get(phone);
      await call('LOGISTICS','PUT',`/requests/${phone.id}/priority`,{priority:'NORMAL',urgency:'URGENT',approval_instance_id:view.approval_instance.id,reason:'Urgent phone supplied'},200);
      await call('ADMIN','PUT',`/config/policies/${saved.id}`,{...config,actions:{type:'REJECT',message:'Urgent paused'}},200);
      await review(422);
      await call('ADMIN','PUT',`/config/policies/${saved.id}`,{...config,is_active:false},200);
      await review(200);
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
      assert.equal((await available()).runs[0].capacity_status,'NOT_PLANNED');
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
      assert.equal(week.days[4].runs[0].capacity_status,'AVAILABLE');
      assert.equal(week.days[3].runs[0].capacity_status,'NOT_PLANNED');
      assert.ok(!('plate_number' in week.days[4].runs[0].trips[0]));
      assert.equal((await call('SALES','GET','/availability?date=2030-11-02&days=7',undefined,200)).data.days.flatMap(d=>d.runs.flatMap(r=>r.trips)).length,0);
      await call('SALES','GET',`/availability?date=${day}&days=365`,undefined,400);
      await call('LOGISTICS','POST','/trips',body,409);
      const view=await available();
      assert.equal(view.runs[0].capacity_status,'AVAILABLE');
      assert.equal(view.runs[1].capacity_status,'NOT_PLANNED');
      assert.equal(view.runs[0].trips[0].remaining_kg,100);
      for(const name of ['plate_number','driver_name','customer_name','delivery_address','driver_id']) assert.ok(!(name in view.runs[0].trips[0]));
      assert.equal((await available('&weight_kg=101')).runs[0].capacity_status,'NO_FIT');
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
      assert.equal((await available()).runs[0].capacity_status,'FULL');
      const legacy=await make({});
      await call('LOGISTICS','POST',`/requests/${legacy.id}/schedule`,{vehicle_id:vehicle.id,scheduled_start:`${day}T10:00:00+08:00`,scheduled_end:`${day}T11:00:00+08:00`},409);
      const afternoon=(await call('LOGISTICS','POST','/trips',{...body,run:'AFTERNOON',scheduled_end:`${day}T18:00:00+08:00`},201)).data;
      await call('SALES','POST',`/trips/${afternoon.id}/cancel`,{reason:'Test'},403);
      await call('LOGISTICS','POST',`/trips/${afternoon.id}/cancel`,{reason:'Vehicle no longer required'},200);
      assert.equal((await available()).runs[1].capacity_status,'NOT_PLANNED');
      assert.ok(Number((await db.query("SELECT count(*) FROM configuration_audit_records WHERE entity_type='delivery_trip'")).rows[0].count)>=5);
      // Cancelled deliveries release capacity; completed stops still consume the trip budget.
      await db.query("UPDATE delivery_schedules SET status='CANCELLED' WHERE delivery_request_id=$1",[r1.id]);
      assert.equal((await available()).runs[0].capacity_status,'LIMITED');
      await db.query('UPDATE vehicles SET is_active=FALSE WHERE id=$1',[vehicle.id]);
      assert.equal((await available()).runs[0].capacity_status,'CHECK_LOGISTICS');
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
      assert.equal(view.previous_approvals.find(a=>a.id===original.approval_instance.id).request_snapshot.delivery_zone,'Local');
      assert.equal(view.previous_approvals.find(a=>a.id===original.approval_instance.id).status,'APPROVED');
      assert.equal(view.changes.find(c=>c.entity_type==='request_correction').after_value.reason,correction.reason);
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
      await releaseApproved(schedule,'Wrong vehicle selection');
      await call('LOGISTICS','POST',`/schedules/${schedule.id}/undo`,{reason:'Again'},409);
      assert.equal((await get(request)).schedules[0].status,'CANCELLED');
      // A correction by Logistics must evaluate the original requester's role, not the editor's role.
      await call('ADMIN','POST','/config/workflows',{name:'Sales correction role test',description:null,conditions:{all:[{field:'requester_role',op:'eq',value:'SALES'}]},priority:0,is_active:true,steps:[{step_order:1,approver_role:'MANAGEMENT',is_required:true}]},201);
      await call('LOGISTICS','POST',`/requests/${request.id}/correct`,next,200);
      view=await get(request);
      assert.equal(view.approval_instance.workflow_name_snapshot,'Sales correction role test');
      assert.equal(view.request.requested_date,'2032-11-02');
      assert.equal(view.previous_approvals.length,4); // Two corrections and two independent Logistics priority reviews.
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
      assert.equal((await available('2034-03-01')).runs[0].capacity_status,'NOT_PLANNED');
      const booking=(await call('LOGISTICS','POST',`/requests/${request.id}/schedule`,{vehicle_id:vehicle.id,driver_id:users.DRIVER.id,scheduled_start:'2034-03-01T10:00:00+08:00',scheduled_end:'2034-03-01T12:00:00+08:00'},201)).data;
      const normal=await available('2034-03-01');
      assert.equal(normal.runs[0].capacity_status,'RESERVED');assert.equal(normal.runs[0].reservations.length,1);
      assert.equal(normal.runs[0].trips.length,0);assert.equal(normal.runs[1].reservations.length,0);
      for(const key of ['request_id','customer_name','delivery_address','driver_name','plate_number','driver_id']) assert.ok(!(key in normal.runs[0].reservations[0]));
      assert.equal((await available('2034-03-01','LOGISTICS')).runs[0].reservations[0].request_id,request.id);
      const project=await create('SALES',{delivery_type:'PROJECT',preferred_run:null,requested_date:'2034-03-01',delivery_zone:'Local'});await approve(project);
      await call('LOGISTICS','POST',`/requests/${project.id}/schedule`,{vehicle_id:vehicle.id,scheduled_start:'2034-03-01T16:00:00+08:00',scheduled_end:'2034-03-03T10:00:00+08:00'},201);
      const span=await available('2034-03-02');
      assert.equal(span.days[0].runs[0].reservations[0].delivery_type,'PROJECT');
      assert.equal(span.days[0].runs[1].capacity_status,'RESERVED');
      assert.equal(span.days[1].runs[0].reservations.length,0);
      await releaseApproved(booking,'Test release');
      assert.equal((await available('2034-03-01')).runs[0].capacity_status,'NOT_PLANNED');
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
      for(const schedule of schedules) await releaseApproved(schedule,'Reassign delivery');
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
      assert.equal((await available()).runs[1].capacity_status,'LIMITED');
      const heavy=await create('SALES',{requested_date:day,delivery_zone:'Local',shipment_weight_kg:80});await approve(heavy);
      await call('LOGISTICS','POST',`/requests/${heavy.id}/trip`,{trip_id:trip.id},201);
      assert.equal((await available()).runs[0].capacity_status,'LIMITED');
      assert.equal((await available('&weight_kg=20.01')).runs[0].capacity_status,'NO_FIT');
      await call('MANAGEMENT','PUT','/config/availability',{limited_load_percent:10,limited_stops:0},200);
      assert.equal((await available()).runs[0].capacity_status,'AVAILABLE');
      assert.equal((await available()).runs[1].capacity_status,'AVAILABLE');
      await call('ADMIN','PUT','/config/availability',{limited_load_percent:20,limited_stops:1},200);
      const last=await create('SALES',{requested_date:day,delivery_zone:'Local',shipment_weight_kg:20});await approve(last);
      await call('LOGISTICS','POST',`/requests/${last.id}/trip`,{trip_id:trip.id},201);
      assert.equal((await available()).runs[0].capacity_status,'FULL');
      assert.equal((await call('SALES','GET','/availability?date=2020-01-01',undefined,200)).data.runs[0].capacity_status,'DEPARTED');
      const audit=(await db.query("SELECT * FROM configuration_audit_records WHERE entity_type='availability' ORDER BY id")).rows;
      assert.equal(audit.length,2);assert.equal(audit[0].actor_id,users.MANAGEMENT.id);
      assert.equal(audit[0].before_value.limited_load_percent,20);assert.equal(audit[0].after_value.limited_load_percent,10);
    });
    await t.test('Glocomp catalog maps destinations server-side and snapshots package/provider details',async()=>{
      await call(null,'GET','/business-details',undefined,401);
      await call('DRIVER','GET','/business-details',undefined,403);
      const catalog=(await call('SALES','GET','/business-details',undefined,200)).data;
      assert.equal(catalog.regions.length,18);assert.equal(catalog.services.length,12);assert.equal(catalog.localities.length,0);
      const config=(await call('MANAGEMENT','GET','/config/business-details',undefined,200)).data;
      assert.equal(config.localities.filter(l=>l.destination_region===null).length,14);
      for(const [region,zone] of [['Selangor','Local'],['Johor','South'],['Penang','North'],['Pahang','East Coast'],['Sabah',"East M'sia"],['Labuan',"East M'sia"]]) {
        const request=await create('SALES',{destination_region:region,delivery_zone:'CLIENT_OVERRIDE'});
        assert.equal((await get(request)).request.delivery_zone,zone);
      }
      await call('SALES','POST','/requests',{...input,destination_region:'Invented'},422);
      await call('SALES','POST','/requests',{...input,destination_region:'International'},422);
      const packages=[{unit:'BX',quantity:3,gross_weight_kg:10,net_weight_kg:9,length_cm:50,width_cm:40,height_cm:30},{unit:'CTN',quantity:2,gross_weight_kg:0.1}];
      const request=await create('SALES',{destination_region:'International',destination_country:'Singapore',delivery_locality:'Test district',transport_service_code:'INTL_FEDEX',shipment_weight_kg:30.2});
      const beforePackaging=await get(request);
      await call('LOGISTICS','PUT',`/requests/${request.id}/packaging`,{packages,expected_packages:beforePackaging.request.packages,approval_instance_id:beforePackaging.approval_instance.id},200);
      const detail=await get(request);assert.equal(detail.request.shipment_weight_kg,'30.20');
      assert.deepEqual(detail.request.packages,packages);assert.equal(detail.request.transport_service_snapshot.provider_name,'FedEX');
      assert.deepEqual(detail.approval_instance.request_snapshot.packages,[]);
      await db.query("UPDATE transport_services SET provider_name='Test rename',is_active=FALSE WHERE code='INTL_FEDEX'");
      assert.equal((await get(request)).request.transport_service_snapshot.provider_name,'FedEX');
      await call('SALES','POST','/requests',{...input,transport_service_code:'INTL_FEDEX'},422);
      await call('SALES','POST','/requests',{...input,transport_service_code:'FAKE'},422);
      await call('SALES','POST','/requests',{...input,packages},400);
      const result=await call('SALES','POST',`/requests/${request.id}/correct`,{approval_instance_id:detail.approval_instance.id,reason:'Use own transport instead',request:{...input,destination_region:'Selangor',transport_service_code:'OWN',shipment_weight_kg:30.2}},200);
      assert.equal(result.data.request.delivery_zone,'Local');
      assert.deepEqual(result.data.request.packages,packages);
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

    await t.test('successful submissions learn per-region areas with concurrent case-insensitive deduplication',async()=>{
      const body={...input,destination_region:'Johor',delivery_locality:'  Skudai  '};
      const [a,b]=await Promise.all([call('SALES','POST','/requests',body,201),call('PROCUREMENT','POST','/requests',{...body,delivery_locality:'skudai'},201)]);
      const catalog=(await call('SALES','GET','/business-details',undefined,200)).data;
      assert.equal(catalog.localities.filter(l=>l.destination_region==='Johor' && l.name.toLowerCase()==='skudai').length,1);
      assert.equal(a.data.request.delivery_locality,'Skudai');assert.equal(b.data.request.delivery_locality,'skudai');
      await call('PRODUCT','POST','/requests',requestFixture({...body,delivery_type:'PROJECT',preferred_run:null,destination_region:'Pahang'}),201);
      assert.equal((await db.query("SELECT count(*) FROM delivery_localities WHERE lower(name)='skudai'")).rows[0].count,'2');
      await call('SALES','POST','/requests',{...body,delivery_locality:'Must not learn',transport_service_code:'DOES_NOT_EXIST'},422);
      assert.equal((await db.query("SELECT count(*) FROM delivery_localities WHERE name='Must not learn'")).rows[0].count,'0');
      await call('SALES','POST','/requests',{...body,destination_region:null,delivery_zone:'Local',delivery_locality:'No region area'},201);
      assert.equal((await db.query("SELECT count(*) FROM delivery_localities WHERE name='No region area'")).rows[0].count,'0');
    });

    await t.test('Management/Admin manage area suggestions without rewriting history; deleted areas can return',async()=>{
      for(const role of ['SALES','PROCUREMENT','PRODUCT','LOGISTICS','DRIVER']) {
        await call(role,'POST','/config/business-details/localities',{name:'Forbidden',destination_region:'Johor'},403);
        await call(role,'PUT','/config/business-details/localities/1',{name:'Forbidden',destination_region:'Johor'},403);
        await call(role,'DELETE','/config/business-details/localities/1',undefined,403);
      }
      await call(null,'POST','/config/business-details/localities',{name:'Forbidden',destination_region:'Johor'},401);
      const saved=(await call('MANAGEMENT','POST','/config/business-details/localities',{name:'UAT new area',destination_region:'Johor'},201)).data;
      await call('ADMIN','POST','/config/business-details/localities',{name:' uat NEW area ',destination_region:'Johor'},409);
      await call('ADMIN','POST','/config/business-details/localities',{name:'Unknown',destination_region:'Not a region'},422);
      await call('ADMIN','POST','/config/business-details/localities',{name:'  ',destination_region:'Johor'},400);
      await call('ADMIN','PUT',`/config/business-details/localities/${saved.id}`,{name:'UAT new area',destination_region:'Johor',role:'ADMIN'},400);
      const request=(await call('SALES','POST','/requests',{...input,destination_region:'Johor',delivery_locality:saved.name},201)).data;
      await call('ADMIN','PUT',`/config/business-details/localities/${saved.id}`,{name:'UAT renamed area',destination_region:'Pahang'},200);
      assert.equal((await get(request.request)).request.delivery_locality,saved.name);
      const snap=(await db.query('SELECT request_snapshot FROM delivery_approval_instances WHERE id=$1',[request.approval_instance.id])).rows[0].request_snapshot;
      assert.equal(snap.delivery_locality,saved.name);assert.equal(snap.destination_region,'Johor');
      await call('MANAGEMENT','DELETE',`/config/business-details/localities/${saved.id}`,undefined,200);
      assert.equal((await db.query('SELECT count(*) FROM delivery_localities WHERE id=$1',[saved.id])).rows[0].count,'0');
      await call('ADMIN','DELETE',`/config/business-details/localities/${saved.id}`,undefined,404);
      await call('SALES','POST','/requests',{...input,destination_region:'Pahang',delivery_locality:'UAT renamed area'},201);
      assert.equal((await db.query("SELECT count(*) FROM delivery_localities WHERE name='UAT renamed area' AND destination_region='Pahang'")).rows[0].count,'1');
      const logs=(await db.query("SELECT before_value,after_value FROM configuration_audit_records WHERE entity_type='business_localities' AND entity_id=$1 ORDER BY id",[String(saved.id)])).rows;
      assert.equal(logs.length,3);assert.equal(logs[0].before_value,null);assert.equal(logs[2].after_value,null);
    });

    await t.test('area learning and request creation roll back together when audit fails',async()=>{
      const before=(await db.query('SELECT count(*) FROM delivery_requests')).rows[0].count;
      await db.query(`CREATE FUNCTION reject_area_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF NEW.entity_type='business_localities' THEN RAISE EXCEPTION 'synthetic audit failure'; END IF; RETURN NEW; END $$;
        CREATE TRIGGER reject_area_audit BEFORE INSERT ON configuration_audit_records FOR EACH ROW EXECUTE FUNCTION reject_area_audit()`);
      try {
        await call('SALES','POST','/requests',{...input,destination_region:'Johor',delivery_locality:'Rollback area'},500);
        assert.equal((await db.query('SELECT count(*) FROM delivery_requests')).rows[0].count,before);
        assert.equal((await db.query("SELECT count(*) FROM delivery_localities WHERE name='Rollback area'")).rows[0].count,'0');
      } finally {await db.query('DROP TRIGGER reject_area_audit ON configuration_audit_records; DROP FUNCTION reject_area_audit()');}
    });

    await t.test('Management/Admin create, rename and disable regions while retaining recorded deliveries',async()=>{
      const region={name:'UAT Region',delivery_zone:'South',is_active:true};
      for(const role of ['SALES','PROCUREMENT','PRODUCT','LOGISTICS','DRIVER']) {
        await call(role,'POST','/config/business-details/regions',region,403);
        await call(role,'POST','/config/business-details/services',{provider_name:'No access',category:'Courier',is_active:true},403);
      }
      await call(null,'POST','/config/business-details/regions',region,401);
      await call('ADMIN','POST','/config/business-details/regions',{...region,is_active:'true'},400);
      await call('ADMIN','POST','/config/business-details/regions',{...region,requires_country:'true'},400);
      await call('ADMIN','POST','/config/business-details/regions',{...region,name:' '},400);
      await call('ADMIN','POST','/config/business-details/regions',{...region,role:'ADMIN'},400);
      await call('MANAGEMENT','POST','/config/business-details/regions',region,201);
      await call('ADMIN','POST','/config/business-details/regions',{...region,name:' uat REGION '},409);
      const request=await create('SALES',{destination_region:region.name,delivery_locality:'UAT regional area',requested_date:'2033-01-04'});
      await approve(request);
      const vehicle=(await call('LOGISTICS','POST','/config/vehicles',{plate_number:'REGION-UAT',vehicle_type:'VAN',max_load_kg:100},201)).data;
      const booking=(await call('LOGISTICS','POST',`/requests/${request.id}/schedule`,{vehicle_id:vehicle.id,scheduled_start:'2033-01-04T10:00:00+08:00',scheduled_end:'2033-01-04T12:00:00+08:00'},201)).data;
      const oldDetail=await get(request);
      await call('ADMIN','PUT','/config/business-details/regions/UAT%20Region',{name:'UAT Renamed Region',delivery_zone:'UAT New Zone',is_active:true},200);
      const current=await get(request);
      assert.deepEqual(current.request,oldDetail.request);assert.deepEqual(current.approval_instance,oldDetail.approval_instance);
      assert.deepEqual(current.schedules.find(s=>s.id===booking.id),oldDetail.schedules.find(s=>s.id===booking.id));
      const catalog=(await call('SALES','GET','/business-details',undefined,200)).data;
      assert.ok(catalog.localities.some(l=>l.name==='UAT regional area' && l.destination_region==='UAT Renamed Region'));
      const fresh=await create('SALES',{destination_region:'UAT Renamed Region'});assert.equal(fresh.delivery_zone,'UAT New Zone');
      await call('ADMIN','PUT','/config/business-details/regions/UAT%20Renamed%20Region',{name:'JOHOR',delivery_zone:'South',is_active:true},409);
      await call('MANAGEMENT','PUT','/config/business-details/regions/UAT%20Renamed%20Region',{delivery_zone:'UAT New Zone',is_active:false},200);
      assert.ok(!(await call('SALES','GET','/business-details',undefined,200)).data.regions.some(r=>r.name==='UAT Renamed Region'));
      await call('SALES','POST','/requests',{...input,destination_region:'UAT Renamed Region'},422);
      await call('ADMIN','PUT','/config/business-details/regions/UAT%20Renamed%20Region',{delivery_zone:'UAT New Zone',is_active:true},200);
      await call('ADMIN','DELETE','/config/business-details/regions/UAT%20Renamed%20Region',undefined,404);
    });

    await t.test('country requirement survives international region renaming and Zone spelling is reused',async()=>{
      const region={name:'UAT Overseas',delivery_zone:'local',requires_country:true,is_active:true};
      const added=(await call('MANAGEMENT','POST','/config/business-details/regions',region,201)).data;assert.equal(added.delivery_zone,'Local');
      await call('SALES','POST','/requests',{...input,destination_region:region.name},422);
      await call('ADMIN','PUT','/config/business-details/regions/UAT%20Overseas',{name:'UAT Global',delivery_zone:'Local',is_active:true},200);
      await call('SALES','POST','/requests',{...input,destination_region:'UAT Global'},422);
      const saved=(await call('SALES','POST','/requests',{...input,destination_region:'UAT Global',destination_country:'Singapore'},201)).data;
      assert.equal(saved.request.destination_country,'Singapore');
    });

    await t.test('new transport options are validated, audited and snapshotted before editing or disabling',async()=>{
      const body={category:'Local courier',provider_name:'UAT Carrier',company_name:'UAT Company',is_active:true};
      const service=(await call('MANAGEMENT','POST','/config/business-details/services',body,201)).data;
      assert.match(service.code,/^CUSTOM_[a-f0-9]+$/);
      await call('ADMIN','POST','/config/business-details/services',{...body,provider_name:' uat CARRIER ',category:'local COURIER'},409);
      await call('ADMIN','POST','/config/business-details/services',{...body,code:'OWN'},400);
      await call('ADMIN','POST','/config/business-details/services',{...body,provider_name:' '},400);
      const saved=(await call('SALES','POST','/requests',{...input,transport_service_code:service.code},201)).data;
      await call('ADMIN','PUT',`/config/business-details/services/${service.code}`,{...body,provider_name:'UAT Renamed Carrier',company_name:'UAT Renamed Company',category:'UAT New Category'},200);
      const current=await get(saved.request);
      assert.deepEqual(current.request.transport_service_snapshot,saved.request.transport_service_snapshot);
      assert.deepEqual(current.approval_instance.request_snapshot.transport_service_snapshot,saved.request.transport_service_snapshot);
      const fresh=(await call('PRODUCT','POST','/requests',{...input,transport_service_code:service.code},201)).data;
      assert.equal(fresh.request.transport_service_snapshot.provider_name,'UAT Renamed Carrier');
      await call('MANAGEMENT','PUT',`/config/business-details/services/${service.code}`,{...body,is_active:false},200);
      await call('SALES','POST','/requests',{...input,transport_service_code:service.code},422);
      assert.ok(!(await call('SALES','GET','/business-details',undefined,200)).data.services.some(s=>s.code===service.code));
      assert.ok((await call('ADMIN','GET','/config/business-details',undefined,200)).data.services.some(s=>s.code===service.code && !s.is_active));
      await call('ADMIN','PUT',`/config/business-details/services/${service.code}`,body,200);
      const logs=(await db.query("SELECT * FROM configuration_audit_records WHERE entity_type='business_services' AND entity_id=$1 ORDER BY id",[service.code])).rows;
      assert.equal(logs.length,4);assert.equal(logs[0].before_value,null);assert.equal(logs[1].before_value.provider_name,'UAT Carrier');
    });

    await t.test('catalog writes serialize duplicates and audit failure rolls back region rename and area mappings',async()=>{
      const body={name:'UAT Concurrent',delivery_zone:'Local',is_active:true};
      const results=await Promise.all([call('MANAGEMENT','POST','/config/business-details/regions',body),call('ADMIN','POST','/config/business-details/regions',{...body,name:'uat concurrent'})]);
      assert.deepEqual(results.map(r=>r.status).sort(),[201,409]);
      const original=(await call('SALES','GET','/business-details',undefined,200)).data.regions.find(r=>r.name.toLowerCase()==='uat concurrent');
      await call('MANAGEMENT','POST','/config/business-details/localities',{name:'Audit area',destination_region:original.name},201);
      const before=(await db.query('SELECT * FROM delivery_localities WHERE destination_region=$1',[original.name])).rows;
      await db.query(`CREATE FUNCTION reject_catalog_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF NEW.entity_type IN ('business_regions','business_services') THEN RAISE EXCEPTION 'synthetic catalog audit failure'; END IF; RETURN NEW; END $$;
        CREATE TRIGGER reject_catalog_audit BEFORE INSERT ON configuration_audit_records FOR EACH ROW EXECUTE FUNCTION reject_catalog_audit()`);
      try {
        await call('ADMIN','PUT',`/config/business-details/regions/${encodeURIComponent(original.name)}`,{...body,name:'UAT Rolled Back Rename'},500);
        await call('ADMIN','POST','/config/business-details/regions',{...body,name:'UAT Failed Region'},500);
        await call('ADMIN','POST','/config/business-details/services',{category:'UAT Category',provider_name:'UAT Failed Provider',is_active:true},500);
        assert.deepEqual((await db.query('SELECT * FROM delivery_localities WHERE destination_region=$1',[original.name])).rows,before);
        assert.equal((await db.query("SELECT count(*) FROM delivery_regions WHERE name IN ('UAT Rolled Back Rename','UAT Failed Region')")).rows[0].count,'0');
        assert.equal((await db.query("SELECT count(*) FROM transport_services WHERE provider_name='UAT Failed Provider'")).rows[0].count,'0');
      } finally {await db.query('DROP TRIGGER reject_catalog_audit ON configuration_audit_records; DROP FUNCTION reject_catalog_audit()');}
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
      assert.equal(Number((await db.query("SELECT count(*) FROM configuration_audit_records WHERE (entity_type='business_regions' AND entity_id='Selangor') OR (entity_type='business_services' AND entity_id='OWN')")).rows[0].count),3);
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
      // Fresh databases have an empty archive because all writes use the live
      // table. INSERT exercises its row trigger even when UPDATE matches no rows.
      await assert.rejects(db.query(`INSERT INTO driver_contact_details(driver_user_id,phone_number,updated_by)
        VALUES($1,$2,$3)`,[driver.id,'+60000000000',users.MANAGEMENT.id]),/historical archive/);
      assert.equal(JSON.stringify((await db.query('SELECT * FROM driver_contact_details ORDER BY driver_user_id')).rows),archiveBefore);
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
