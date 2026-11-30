import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {readdir,readFile} from 'node:fs/promises';
import pg from 'pg';
import pool from '../src/config/db.js';
import {createApp} from '../server.js';
import {hashToken} from '../src/auth.js';
import {userSnapshot,USER_ROLES,changeUser} from '../src/services/users.js';
import {driverContactStore} from '../src/services/driverContacts.js';

test('Admin users: real database, HTTP authorization, audit and access lifecycle',{timeout:60000},async t=>{
  const schema=`df_users_test_${Date.now()}_${randomBytes(3).toString('hex')}`;
  let db,server;
  try {
    await pool.query(`CREATE SCHEMA ${schema}`);
    console.log(`Users test schema retained: ${schema}`);
    db=new pg.Pool({...pool.options,password:pool.options.password,options:`-c search_path=${schema}`,max:10});
    const migrations=new URL('../../database/migrations/',import.meta.url);
    for(const file of (await readdir(migrations)).filter(f=>/^\d{3}_.+\.sql$/.test(f)).sort()) await db.query(await readFile(new URL(file,migrations),'utf8'));
    const users={},tokens={},created={};
    async function tokenFor(user) {
      const token=randomBytes(32).toString('hex');
      await db.query("INSERT INTO api_access_tokens(user_id,token_hash,expires_at) VALUES($1,$2,NOW()+INTERVAL '1 hour')",[user.id,hashToken(token)]);
      return token;
    }
    for(const role of USER_ROLES) {
      users[role]=(await db.query('INSERT INTO app_users(full_name,email,role) VALUES($1,$2,$3) RETURNING *',[role,`${role}@users.test`,role])).rows[0];
      tokens[role]=await tokenFor(users[role]);
    }
    server=createApp(db).listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
    const url=`http://127.0.0.1:${server.address().port}/api`;
    async function call(actor,method,path,body,status) {
      const response=await fetch(url+path,{method,headers:{'Content-Type':'application/json',...(actor?{Authorization:`Bearer ${tokens[actor] ?? actor}`}:{})},...(body===undefined?{}:{body:JSON.stringify(body)})});
      const data=await response.json();
      if(status) assert.equal(response.status,status,`${method} ${path}: ${JSON.stringify(data)}`);
      return {status:response.status,data};
    }
    const list=async()=> (await call('ADMIN','GET','/config/users',undefined,200)).data;
    const find=async user=>(await list()).find(row=>row.id===user.id);
    const profile={full_name:'New User',email:'new.user@example.test',phone_number:'012-3456789',role:'SALES'};

    await t.test('only Admin may list, create, edit, change access or read history',async()=>{
      await call(null,'GET','/config/users',undefined,401);
      for(const role of USER_ROLES.filter(r=>r!=='ADMIN')) {
        for(const [method,path,body] of [['GET','/config/users'],['POST','/config/users',profile],['PUT',`/config/users/${users.SALES.id}`,{}],['PATCH',`/config/users/${users.SALES.id}/role`,{}],['PATCH',`/config/users/${users.SALES.id}/status`,{}],['GET',`/config/users/${users.ADMIN.id}/history`]]) await call(role,method,path,body,403);
      }
      await call('ADMIN','GET','/config/users?after=bad',undefined,400);
    });
    await t.test('create every role, normalize contacts and reject duplicates or privileged input',async()=>{
      const count=(await db.query('SELECT count(*) FROM api_access_tokens')).rows[0].count;
      for(const role of USER_ROLES) {
        const input={...profile,full_name:`Created ${role}`,email:`Created.${role}@example.test`,role};
        created[role]=(await call('ADMIN','POST','/config/users',input,201)).data;
        assert.equal(created[role].phone_number,'+60123456789');assert.equal(created[role].role,role);assert.equal(created[role].is_active,true);
        assert.equal((await find(created[role])).phone_number,'+60123456789');
      }
      assert.equal((await db.query('SELECT count(*) FROM api_access_tokens')).rows[0].count,count);
      for(const patch of [{role:'OWNER'},{email:'bad'},{email:'bad@example.test\nextra'},{full_name:' '},{phone_number:'bad'},{is_active:false},{password:'secret'},{id:999},{role:'DRIVER',phone_number:null}]) await call('ADMIN','POST','/config/users',{...profile,...patch},400);
      await call('ADMIN','POST','/config/users',{...profile,email:'CREATED.SALES@EXAMPLE.TEST'},409);
      const results=await Promise.all([1,2].map(()=>call('ADMIN','POST','/config/users',{...profile,email:'concurrent@example.test'})));
      assert.deepEqual(results.map(r=>r.status).sort(),[201,409]);
      const noPhone=(await call('ADMIN','POST','/config/users',{...profile,email:'optional@example.test',phone_number:null},201)).data;
      assert.equal(noPhone.phone_number,null);
      const history=(await call('ADMIN','GET',`/config/users/${created.SALES.id}/history`,undefined,200)).data;
      assert.equal(history[0].actor_id,users.ADMIN.id);assert.equal(history[0].before_value,null);assert.equal(history[0].after_value.action,'CREATED');
    });
    await t.test('profile editing is audited, optimistic and cannot change roles or status',async()=>{
      const before=await find(created.SALES);
      const input={full_name:'Edited Sales',email:'edited.sales@example.test',phone_number:'+65 8123 4567',expected:userSnapshot(before)};
      const saved=(await call('ADMIN','PUT',`/config/users/${before.id}`,input,200)).data;
      assert.equal(saved.phone_number,'+6581234567');assert.equal(saved.role,'SALES');
      await call('ADMIN','PUT',`/config/users/${before.id}`,input,409);
      for(const patch of [{role:'ADMIN'},{is_active:false},{expected:{}},{phone_number:'invalid'}]) await call('ADMIN','PUT',`/config/users/${before.id}`,{...input,...patch},400);
      await call('ADMIN','PUT',`/config/users/${before.id}`,{...input,email:users.ADMIN.email,expected:userSnapshot(saved)},409);
      const history=(await call('ADMIN','GET',`/config/users/${before.id}/history`,undefined,200)).data;
      assert.equal(history[0].before_value.email,before.email);assert.equal(history[0].after_value.email,saved.email);
    });
    await t.test('role changes revoke old access; driver transitions keep one current phone source',async()=>{
      const user=await find(created.PRODUCT),oldToken=await tokenFor(user);
      await call(oldToken,'GET','/me',undefined,200);
      let saved=(await call('ADMIN','PATCH',`/config/users/${user.id}/role`,{role:'DRIVER',reason:'Driver duties',expected:userSnapshot(user)},200)).data;
      await call(oldToken,'GET','/me',undefined,401);
      assert.equal((await find(user)).phone_number,'+60123456789');
      assert.equal((await db.query('SELECT staff_phone_e164 FROM app_users WHERE id=$1',[user.id])).rows[0].staff_phone_e164,null);
      const drivers=(await call('LOGISTICS','GET','/config/drivers',undefined,200)).data;
      assert.equal(drivers.find(row=>row.id===user.id).phone_number,'+60123456789');
      await call('LOGISTICS','PUT',`/config/drivers/${user.id}`,{full_name:saved.full_name,email:saved.email,phone_number:'019-7654321'},200);
      saved=await find(user);assert.equal(saved.phone_number,'+60197654321');
      saved=(await call('ADMIN','PATCH',`/config/users/${user.id}/role`,{role:'SALES',reason:'Sales duties',expected:userSnapshot(saved)},200)).data;
      assert.equal(saved.phone_number,'+60197654321');assert.equal((await find(user)).phone_number,saved.phone_number);
      assert.equal((await call('LOGISTICS','GET','/drivers',undefined,200)).data.some(row=>row.id===user.id),false);
      const empty=await find(users.SALES);
      await call('ADMIN','PATCH',`/config/users/${empty.id}/role`,{role:'DRIVER',reason:'Missing phone',expected:userSnapshot(empty)},400);
    });
    await t.test('new Admin access requires a fresh token and demotion removes it immediately',async()=>{
      let user=await find(created.MANAGEMENT);
      const oldToken=await tokenFor(user);
      await call(oldToken,'GET','/config/users',undefined,403);
      user=(await call('ADMIN','PATCH',`/config/users/${user.id}/role`,{role:'ADMIN',reason:'Admin coverage',expected:userSnapshot(user)},200)).data;
      await call(oldToken,'GET','/config/users',undefined,401);
      const adminToken=await tokenFor(user);
      await call(adminToken,'GET','/config/users',undefined,200);
      await call('ADMIN','PATCH',`/config/users/${user.id}/role`,{role:'MANAGEMENT',reason:'End temporary coverage',expected:userSnapshot(user)},200);
      await call(adminToken,'GET','/config/users',undefined,401);
    });
    await t.test('deactivation preserves records, blocks access and never resurrects revoked tokens',async()=>{
      const user=await find(created.PROCUREMENT),token=await tokenFor(user);
      const request=(await db.query("INSERT INTO delivery_requests(requested_by,customer_name,delivery_address,delivery_type,requested_date) VALUES($1,'History','Synthetic','PROJECT','2026-11-01') RETURNING *",[user.id])).rows[0];
      let saved=(await call('ADMIN','PATCH',`/config/users/${user.id}/status`,{is_active:false,reason:'No longer assigned',expected:userSnapshot(user)},200)).data;
      await call(token,'GET','/me',undefined,401);
      assert.equal((await db.query('SELECT requested_by FROM delivery_requests WHERE id=$1',[request.id])).rows[0].requested_by,user.id);
      saved=(await call('ADMIN','PATCH',`/config/users/${user.id}/status`,{is_active:true,reason:'Returned',expected:userSnapshot(saved)},200)).data;
      await call(token,'GET','/me',undefined,401);
      await call(await tokenFor(saved),'GET','/me',undefined,200);
      await call('ADMIN','DELETE',`/config/users/${user.id}`,undefined,404);
    });
    await t.test('active driver bookings prevent deactivation or reassignment to another role',async()=>{
      const user=await find(created.DRIVER);
      const request=(await db.query("INSERT INTO delivery_requests(requested_by,customer_name,delivery_address,delivery_type,requested_date,status) VALUES($1,'Driver booking','Synthetic','PROJECT','2099-01-01','APPROVED') RETURNING id",[users.SALES.id])).rows[0];
      await db.query("INSERT INTO delivery_schedules(delivery_request_id,driver_id,scheduled_start,scheduled_end) VALUES($1,$2,'2099-01-01T01:00Z','2099-01-01T03:00Z')",[request.id,user.id]);
      await call('ADMIN','PATCH',`/config/users/${user.id}/role`,{role:'SALES',reason:'Reassign role',expected:userSnapshot(user)},409);
      await call('ADMIN','PATCH',`/config/users/${user.id}/status`,{is_active:false,reason:'Deactivate',expected:userSnapshot(user)},409);
      const legacy=await find(users.DRIVER);
      await call('ADMIN','PATCH',`/config/users/${legacy.id}/status`,{is_active:false,reason:'Unused legacy account',expected:userSnapshot(legacy)},200);
    });
    await t.test('audit failure rolls back profile, role, phone and access changes',async()=>{
      await db.query(`CREATE FUNCTION reject_test_user_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
        IF NEW.entity_type='user' AND (NEW.after_value->>'reason'='Force audit failure' OR NEW.after_value->>'email'='fault@example.test') THEN RAISE EXCEPTION 'Test audit failure'; END IF; RETURN NEW; END $$;
        CREATE TRIGGER reject_test_user_audit BEFORE INSERT ON configuration_audit_records FOR EACH ROW EXECUTE FUNCTION reject_test_user_audit()`);
      await call('ADMIN','POST','/config/users',{...profile,email:'fault@example.test'},500);
      assert.equal((await db.query("SELECT 1 FROM app_users WHERE email='fault@example.test'")).rowCount,0);
      const user=await find(created.LOGISTICS),token=await tokenFor(user);
      await call('ADMIN','PATCH',`/config/users/${user.id}/role`,{role:'ADMIN',reason:'Force audit failure',expected:userSnapshot(user)},500);
      assert.deepEqual(await find(user),user);
      await call(token,'GET','/me',undefined,200);
      await call('ADMIN','PUT',`/config/users/${user.id}`,{full_name:'Fault',email:'fault@example.test',phone_number:'+6581234567',expected:userSnapshot(user)},500);
      assert.deepEqual(await find(user),user);
    });
    await t.test('canonical 012 contacts remain shared with Resources after migration',async()=>{
      if((await driverContactStore(db)).table!=='driver_contacts') {
        await db.query(`CREATE TABLE driver_contacts(driver_id BIGINT PRIMARY KEY REFERENCES app_users(id),phone_country_code VARCHAR(5) NOT NULL,phone_number VARCHAR(20) NOT NULL,updated_by BIGINT REFERENCES app_users(id),created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`);
        await db.query(await readFile(new URL('fixtures/012_unify_driver_contacts.sql',import.meta.url),'utf8'));
      }
      const driver=(await call('ADMIN','POST','/config/users',{...profile,email:'canonical.user@example.test',role:'DRIVER'},201)).data;
      await call('LOGISTICS','PUT',`/config/drivers/${driver.id}`,{full_name:driver.full_name,email:driver.email,phone_number:'018-7654321'},200);
      let saved=await find(driver);assert.equal(saved.phone_number,'+60187654321');
      saved=(await call('ADMIN','PUT',`/config/users/${driver.id}`,{full_name:'Canonical Edited',email:driver.email,phone_number:'017-7654321',expected:userSnapshot(saved)},200)).data;
      assert.equal((await db.query('SELECT phone_e164 FROM driver_contacts WHERE driver_id=$1',[driver.id])).rows[0].phone_e164,'+60177654321');
      assert.equal((await db.query('SELECT 1 FROM driver_contact_details WHERE driver_user_id=$1',[driver.id])).rowCount,0);
      assert.equal((await call('LOGISTICS','GET','/drivers',undefined,200)).data.find(row=>row.id===driver.id).phone_number,saved.phone_number);
      assert.equal((await call('ADMIN','GET',`/config/users/${driver.id}/history`,undefined,200)).data.length,3);
    });
    await t.test('last Admin protection and concurrent demotions cannot lock out administration',async()=>{
      let spare=await find(created.ADMIN);
      spare=(await call('ADMIN','PATCH',`/config/users/${spare.id}/status`,{is_active:false,reason:'Test last Admin',expected:userSnapshot(spare)},200)).data;
      const original=await find(users.ADMIN);
      await call('ADMIN','PATCH',`/config/users/${original.id}/status`,{is_active:false,reason:'Would lock out',expected:userSnapshot(original)},409);
      await call('ADMIN','PATCH',`/config/users/${original.id}/role`,{role:'SALES',reason:'Would lock out',expected:userSnapshot(original)},409);
      spare=(await call('ADMIN','PATCH',`/config/users/${spare.id}/status`,{is_active:true,reason:'Restore second Admin',expected:userSnapshot(spare)},200)).data;
      const spareToken=await tokenFor(spare);
      const results=await Promise.all([[original,'ADMIN'],[spare,spareToken]].map(([user,actor])=>call(actor,'PATCH',`/config/users/${user.id}/role`,{role:'SALES',reason:'Concurrent self demotion',expected:userSnapshot(user)})));
      assert.equal(results.filter(r=>r.status===200).length,1);
      assert.ok(results.every(r=>[200,401,403,409].includes(r.status)));
      assert.equal((await db.query("SELECT count(*) FROM app_users WHERE role='ADMIN' AND is_active")).rows[0].count,'1');
      // A stale actor object cannot bypass the role check after waiting for a lock.
      const demoted=(await db.query("SELECT id FROM app_users WHERE id=ANY($1::bigint[]) AND role='SALES'",[[original.id,spare.id]])).rows[0];
      await assert.rejects(changeUser(db,{id:demoted.id,role:'ADMIN'},created.SALES.id,'status',{is_active:false,reason:'Stale actor',expected:userSnapshot(created.SALES)}),/Active Admin/);
    });
  } finally { if(server) await new Promise(resolve=>server.close(resolve));if(db) await db.end();await pool.end(); }
});
