import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import pg from 'pg';
import pool from '../src/config/db.js';
import {createApp} from '../server.js';
import {hashToken} from '../src/auth.js';
import {publishedStatus} from '../src/services/departureStatus.js';

test('manual departure labels: publication, privacy, stale plans and scheduling safeguards',{timeout:90000},async t=>{
  const schema=`df_departure_${Date.now()}_${randomBytes(3).toString('hex')}`;
  let db,server;
  try {
    await pool.query(`CREATE SCHEMA ${schema}`);console.log('Departure-status test schema retained:',schema);
    db=new pg.Pool({...pool.options,password:pool.options.password,options:`-c search_path=${schema}`});
    const dir=new URL('../../database/migrations/',import.meta.url);
    for(const file of (await readdir(dir)).filter(f=>/^\d{3}_.+\.sql$/.test(f)).sort())await db.query(await readFile(new URL(file,dir),'utf8'));
  // Existing scheduling regressions exercise pre-039 approval requirements.
  await db.query('ALTER TABLE delivery_requests ALTER COLUMN requires_project_cost_approval SET DEFAULT FALSE');
    const users={},tokens={};
    for(const role of ['SALES','PROCUREMENT','PRODUCT','LOGISTICS','MANAGEMENT','ADMIN','DRIVER']) {
      users[role]=(await db.query('INSERT INTO app_users(full_name,email,role) VALUES($1,$2,$1) RETURNING id',[role,role+'@departure.test.invalid'])).rows[0].id;
      tokens[role]=randomBytes(32).toString('hex');
      await db.query("INSERT INTO api_access_tokens(user_id,token_hash,expires_at) VALUES($1,$2,NOW()+INTERVAL '1 hour')",[users[role],hashToken(tokens[role])]);
    }
    const vehicle=(await db.query("INSERT INTO vehicles(plate_number,vehicle_type,max_load_kg) VALUES('PRIVATE-DEPARTURE-VAN','VAN',100) RETURNING id")).rows[0].id;
    server=createApp(db).listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
    const root=`http://127.0.0.1:${server.address().port}/api`,day='2037-02-02';
    async function call(role,method,path,body,expected=200) {
      const res=await fetch(root+path,{method,headers:{...(role?{Authorization:`Bearer ${tokens[role]}`} : {}),'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});
      const data=await res.json();assert.equal(res.status,expected,`${method} ${path}: ${data.error??res.status}`);return data;
    }
    const view=(role='LOGISTICS',zone='South',extra='')=>call(role,'GET',`/availability?date=${day}&zone=${encodeURIComponent(zone)}${extra}`);
    async function input(status='AVAILABLE',zone='South',run='MORNING') {
      const data=await view('LOGISTICS',zone),slot=data.runs.find(r=>r.run===run);
      return {date:day,run,delivery_zone:zone,status,note:'Synthetic reviewed plan for Sales',expected_version:slot.version,plan_signature:slot.plan_signature};
    }
    let trip;
    await t.test('new migration is additive; planned capacity never auto-publishes Available',async()=>{
      assert.equal((await db.query('SELECT count(*)::int AS n FROM departure_status_publications')).rows[0].n,0);
      await db.query("UPDATE app_users SET driver_working_hours='[]'::jsonb WHERE id=$1",[users.DRIVER]);
      trip=await call('LOGISTICS','POST','/trips',{date:day,run:'MORNING',delivery_zone:'South',vehicle_id:vehicle,driver_id:users.DRIVER,max_stops:2,scheduled_end:`${day}T12:00:00+08:00`},201);
      assert.deepEqual((await view()).runs[0].trips[0].driver_working_hours,[]);
      const data=await view('SALES');assert.equal(data.status_source,'MANUAL');assert.equal(data.runs[0].status,'NOT_PLANNED');assert.equal(data.runs[0].capacity_status,'AVAILABLE');
      assert.equal(Object.hasOwn(data.runs[0].trips[0],'driver_working_hours'),false);
      assert.equal(data.runs[0].trips[0].remaining_kg,100);
    });
    await t.test('server permits only Logistics/Management publishing and rejects forged fields',async()=>{
      const body=await input();
      await call(null,'PUT','/availability/status',body,401);
      for(const role of ['SALES','PROCUREMENT','PRODUCT','ADMIN','DRIVER'])await call(role,'PUT','/availability/status',body,403);
      for(const patch of [{role:'MANAGEMENT'},{published_by:users.MANAGEMENT},{status:'DEPARTED'},{note:' '},{plan_signature:'x'},{expected_version:-1},{date:'2037-02-30'},{run:'NIGHT'}])await call('LOGISTICS','PUT','/availability/status',{...body,...patch},400);
      await call('LOGISTICS','PUT','/availability/status',{...body,delivery_zone:'Invented'},422);
      await call('LOGISTICS','PUT','/availability/status',{...body,delivery_zone:''},400);
      await call('LOGISTICS','PUT','/availability/status',{...body,delivery_zone:' south '});
      const slot=(await view('SALES')).runs[0];assert.equal(slot.status,'AVAILABLE');assert.equal(slot.zone,'South');assert.equal(slot.version,1);
    });
    await t.test('all zones stay separate; notes are public but identities, signatures and history stay protected',async()=>{
      await call('MANAGEMENT','PUT','/availability/status',await input('FULL','North'));
      const all=await view('SALES',''),south=all.runs[0].zone_statuses.find(r=>r.zone==='South'),north=all.runs[0].zone_statuses.find(r=>r.zone==='North');
      assert.equal(south.status,'AVAILABLE');assert.equal(north.status,'FULL');assert.equal(all.runs[0].status,'NOT_PLANNED');
      for(const role of ['SALES','PROCUREMENT','PRODUCT']) {
        const data=await view(role);assert.equal(data.runs[0].note,'Synthetic reviewed plan for Sales');
        const json=JSON.stringify(data);for(const value of ['PRIVATE-DEPARTURE-VAN','driver_name','plan_signature','published_by','@departure.test.invalid'])assert.ok(!json.includes(value));
        await call(role,'GET',`/availability/status/history?date=${day}&run=MORNING&delivery_zone=South`,undefined,403);
      }
      assert.equal((await view('SALES','South','&weight_kg=101')).runs[0].status,'AVAILABLE');
      assert.equal((await view('SALES','South','&weight_kg=101')).runs[0].capacity_status,'NO_FIT');
      assert.equal((await view('SALES','South','&vehicle_type=TRUCK')).runs[0].status,'AVAILABLE');
    });
    await t.test('five labels, independent departures and latest publication audit are preserved',async()=>{
      for(const status of ['LIMITED','FULL','UNAVAILABLE','NOT_PLANNED','AVAILABLE'])await call('MANAGEMENT','PUT','/availability/status',await input(status));
      await call('LOGISTICS','PUT','/availability/status',await input('UNAVAILABLE','South','AFTERNOON'));
      assert.equal((await view('SALES')).runs[1].status,'UNAVAILABLE');
      const history=await call('ADMIN','GET',`/availability/status/history?date=${day}&run=MORNING&delivery_zone=south`);
      assert.equal(history.length,6);assert.equal(history[0].version,6);assert.equal(history[0].actor_name,'MANAGEMENT');assert.equal(history[0].previous_status,'NOT_PLANNED');
      const week=await view('SALES','South','&days=7');assert.equal(week.days[1].runs[0].status,'NOT_PLANNED');
    });
    await t.test('concurrent publishers cannot overwrite the same revision',async()=>{
      const body=await input('LIMITED');
      const res=await Promise.all(['LOGISTICS','MANAGEMENT'].map(role=>fetch(root+'/availability/status',{method:'PUT',headers:{Authorization:`Bearer ${tokens[role]}`,'Content-Type':'application/json'},body:JSON.stringify(body)})));
      assert.deepEqual(res.map(r=>r.status).sort(),[200,409]);
    });
    await t.test('booking changes require re-review and stale drafts cannot republish',async()=>{
      const draft=await input();
      const request=(await db.query(`INSERT INTO delivery_requests(requested_by,customer_name,delivery_address,delivery_type,requested_date,status,shipment_weight_kg,so_number,delivery_zone,preferred_run,requires_batch_plan,priority_review_required)
        VALUES($1,'Synthetic','Synthetic','NORMAL',$2,'APPROVED',10,'SO-DEPARTURE','South','MORNING',FALSE,FALSE) RETURNING id`,[users.SALES,day])).rows[0];
      await call('LOGISTICS','POST',`/requests/${request.id}/trip`,{trip_id:trip.id},201);
      const slot=(await view('SALES')).runs[0];assert.equal(slot.status,'NEEDS_REVIEW');assert.equal(slot.needs_review,true);assert.equal(slot.published_status,'LIMITED');assert.equal(slot.trips[0].remaining_kg,90);
      // Shared fleet resources changed: North's label for the same departure is stale too.
      assert.equal((await view('SALES','North')).runs[0].status,'NEEDS_REVIEW');
      // Both departures share the day's fleet and return journey planning.
      assert.equal((await view('SALES')).runs[1].status,'NEEDS_REVIEW');
      await call('LOGISTICS','PUT','/availability/status',draft,409);
      await call('LOGISTICS','PUT','/availability/status',await input());assert.equal((await view('SALES')).runs[0].needs_review,false);
    });
    await t.test('fleet changes invalidate publications while calculations/labels cannot bypass capacity or approvals',async()=>{
      const stale=await input();
      await call('MANAGEMENT','PUT',`/config/vehicles/${vehicle}`,{plate_number:'PRIVATE-DEPARTURE-VAN',vehicle_type:'VAN',max_load_kg:120});
      assert.equal((await view('SALES')).runs[0].status,'NEEDS_REVIEW');
      await call('LOGISTICS','PUT','/availability/status',stale,409);
      await call('LOGISTICS','PUT','/availability/status',await input());
      for(const [status,weight] of [['APPROVED',121],['PENDING',1]]) {
        const r=(await db.query(`INSERT INTO delivery_requests(requested_by,customer_name,delivery_address,delivery_type,requested_date,status,shipment_weight_kg,delivery_zone,preferred_run,requires_batch_plan,priority_review_required)
          VALUES($1,'Synthetic','Synthetic','NORMAL',$2,$3,$4,'South','MORNING',FALSE,FALSE) RETURNING id`,[users.SALES,day,status,weight])).rows[0];
        await call('LOGISTICS','POST',`/requests/${r.id}/trip`,{trip_id:trip.id},409);
      }
      await call('LOGISTICS','POST','/trips',{date:day,run:'MORNING',delivery_zone:'South',vehicle_id:vehicle,driver_id:users.DRIVER,max_stops:2,scheduled_end:`${day}T12:00:00+08:00`},409);
    });
    await t.test('cancelled attempts and trip cancellation invalidate a previously published plan',async()=>{
      await db.query("UPDATE delivery_schedules SET status='CANCELLED' WHERE trip_id=$1",[trip.id]);
      assert.equal((await view()).runs[0].status,'NEEDS_REVIEW');
      await call('LOGISTICS','PUT','/availability/status',await input());
      await call('LOGISTICS','POST',`/trips/${trip.id}/cancel`,{reason:'Synthetic empty trip cancellation'});
      assert.equal((await view()).runs[0].status,'NEEDS_REVIEW');
      await call('LOGISTICS','PUT','/availability/status',await input('NOT_PLANNED'));
      assert.equal((await view('SALES')).runs[0].status,'NOT_PLANNED');
    });
    await t.test('a booking starting after the departure still prompts review of the operating day',async()=>{
      await call('LOGISTICS','PUT','/availability/status',await input('AVAILABLE'));
      const request=(await db.query(`INSERT INTO delivery_requests(requested_by,customer_name,delivery_address,delivery_type,requested_date,status,shipment_weight_kg,delivery_zone,requires_batch_plan,priority_review_required)
        VALUES($1,'Synthetic','Synthetic','PROJECT',$2,'APPROVED',10,'South',FALSE,FALSE) RETURNING id`,[users.SALES,day])).rows[0];
      await call('LOGISTICS','POST',`/requests/${request.id}/schedule`,{vehicle_id:vehicle,driver_id:users.DRIVER,scheduled_start:`${day}T10:30:00+08:00`,scheduled_end:`${day}T11:30:00+08:00`},201);
      assert.equal((await view('SALES')).runs[0].status,'NEEDS_REVIEW');
      await call('LOGISTICS','PUT','/availability/status',await input('NOT_PLANNED'));
    });
    await t.test('audit failure rolls back publication and revision',async()=>{
      const before=(await view()).runs[0];
      await db.query("CREATE FUNCTION reject_status_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.entity_type='departure_status' THEN RAISE EXCEPTION 'synthetic failure'; END IF; RETURN NEW; END $$");
      await db.query('CREATE TRIGGER reject_status_audit BEFORE INSERT ON configuration_audit_records FOR EACH ROW EXECUTE FUNCTION reject_status_audit()');
      await call('LOGISTICS','PUT','/availability/status',await input('FULL'),500);
      assert.equal((await view()).runs[0].version,before.version);assert.equal((await view()).runs[0].status,before.status);
      await db.query('DROP TRIGGER reject_status_audit ON configuration_audit_records');
    });
    await t.test('past departures always close, cannot publish again, and Malaysia departure boundary is exact',async()=>{
      const signature='a'.repeat(64),publication={plan_signature:signature,status:'AVAILABLE',version:1};
      const departure=`${day}T10:00:00+08:00`;
      assert.equal(publishedStatus(publication,signature,departure,Date.parse(`${day}T01:59:59Z`)).status,'AVAILABLE');
      assert.equal(publishedStatus(publication,signature,departure,Date.parse(`${day}T02:00:00Z`)).status,'DEPARTED');
      const past=await call('LOGISTICS','GET','/availability?date=2020-01-01&zone=South');
      await call('LOGISTICS','PUT','/availability/status',{...await input(),date:'2020-01-01',expected_version:0,plan_signature:past.runs[0].plan_signature},409);
      assert.ok(past.runs.every(r=>r.status==='DEPARTED'));
    });
    await t.test('disabled zone configuration invalidates labels and prevents new publication without hiding history',async()=>{
      await call('LOGISTICS','PUT','/availability/status',await input('AVAILABLE'));
      await db.query("UPDATE delivery_regions SET is_active=FALSE WHERE delivery_zone='South'");
      const data=await view();assert.equal(data.runs[0].status,'NEEDS_REVIEW');assert.ok(!data.publishable_zones.includes('South'));
      await call('LOGISTICS','PUT','/availability/status',await input(),422);
      assert.ok((await call('LOGISTICS','GET',`/availability/status/history?date=${day}&run=MORNING&delivery_zone=South`)).length>0);
    });
  } finally {
    if(server){server.closeAllConnections?.();await new Promise(r=>server.close(r));}
    if(db)await db.end();await pool.end();
  }
});
