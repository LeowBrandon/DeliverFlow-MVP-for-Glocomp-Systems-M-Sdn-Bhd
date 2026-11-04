import {reviewPriority} from './priorityReview.js';
import {randomBytes} from 'node:crypto';
import {check} from '../errors.js';
import {submit,savePackaging,decide} from './deliveries.js';
import {saveAllocation,confirmAllocation} from './allocations.js';
import {fleetRateCard} from './ownFleetRates.js';
import {submitProjectFleetCost,decideProjectFleetCost} from './projectFleetCosts.js';
import {createLink,resolveLink} from './podLinks.js';
import {saveBatchPlan} from './batches.js';
import {createLoginLink} from './driverLogin.js';

// Only the explicit isolated demo calls this fixture builder. No client-supplied
// driver, request, schedule or actor IDs are accepted.
export async function demoDriverLink(db,users,expiresAt,cached,now=Date.now()) {
  check(/search_path=df_demo_\d+_[a-f0-9]{8}(?:\s|$)/.test(db.options?.options ?? ''),403,'Isolated demo required');
  const guard=await db.connect();
  try {
    await guard.query('SELECT pg_advisory_lock(hashtext(current_schema()),7512404)');
    async function actor(role) {
      const user=(await db.query('SELECT id,role FROM app_users WHERE id=$1 AND role=$2 AND is_active=TRUE',[users[role],role])).rows[0];
      check(user,409,`The demo ${role} account is unavailable`);return user;
    }
    const driver=await actor('DRIVER');
    const saved=cached.get(String(driver.id));
    if(saved && await resolveLink(db,saved.secret)) return `/pod/${saved.secret}`;
    let assigned=(await db.query(`SELECT s.id FROM delivery_schedules s JOIN vehicles v ON v.id=s.vehicle_id
      WHERE s.driver_id=$1 AND s.status IN ('PLANNED','IN_PROGRESS') AND (s.status='IN_PROGRESS' OR s.scheduled_end>clock_timestamp()) AND v.is_active=TRUE ORDER BY s.id LIMIT 1`,[driver.id])).rows[0];
    const logistics=await actor('LOGISTICS');
    if(!assigned) {
      // Project timing permits a fresh non-overlapping synthetic attempt after
      // an earlier demo delivery is completed. Never reopen completed schedules.
      const latest=(await db.query("SELECT max(scheduled_end) AS last_end FROM delivery_schedules WHERE driver_id=$1 AND status<>'CANCELLED'",[driver.id])).rows[0].last_end;
      const start=new Date(Math.max(now+3600000,latest?+new Date(latest)+900000:0));
      const end=new Date(+start+3600000);
      const date=new Date(+start+8*3600000).toISOString().slice(0,10);
      let result=await submit(db,await actor('SALES'),{so_number:'UAT-SO-001',customer_contact_phone:'+60000000000',customer_contact_name:'Synthetic demo site PIC',project_details:{site_name:'Synthetic demo site',access_start:start.toISOString(),access_end:end.toISOString(),requested_manpower:null,requested_equipment:null},customer_name:'Demo POD attempt — synthetic',delivery_address:'Synthetic demo destination',delivery_type:'PROJECT',requested_date:date,shipment_weight_kg:10,destination_region:'Selangor',delivery_zone:'Local'});
      result=await reviewPriority(db,logistics,String(result.request.id),{priority:'NORMAL',urgency:'NORMAL',approval_instance_id:String(result.approval_instance.id),reason:'Synthetic driver demo review'});
      await savePackaging(db,logistics,String(result.request.id),{packages:[{unit:'BX',quantity:1,gross_weight_kg:10}],expected_packages:[],approval_instance_id:String(result.approval_instance.id)});
      for(let count=0;count<100;count++) {
        const step=(await db.query("SELECT * FROM delivery_approval_instance_steps WHERE approval_instance_id=$1 AND status='READY' ORDER BY step_order,id LIMIT 1",[result.approval_instance.id])).rows[0];
        if(!step) break;
        await decide(db,await actor(step.approver_role),String(result.request.id),String(step.id),{decision:'APPROVED',remarks:'Synthetic driver demo setup'});
      }
      const vehicle=(await db.query("INSERT INTO vehicles(plate_number,vehicle_type,max_load_kg) VALUES($1,'VAN',1000) RETURNING id",[`DEMO-POD-${randomBytes(5).toString('hex')}`])).rows[0];
      const plan=await saveBatchPlan(db,logistics,String(result.request.id),{approval_instance_id:result.approval_instance.id,reason:'Synthetic driver demo delivery',batches:[{do_number:'UAT-DO-'+randomBytes(6).toString('hex'),weight_kg:10,requested_date:date,quantities:[1]}]});
      await db.query(`INSERT INTO driver_contacts(driver_id,phone_e164,updated_by) VALUES($1,$3,$2)
        ON CONFLICT(driver_id) DO UPDATE SET phone_e164=coalesce(driver_contacts.phone_e164,EXCLUDED.phone_e164)`,[driver.id,logistics.id,'+6000'+String(driver.id).padStart(8,'0')]);
      const rates=await fleetRateCard(db);
      const allocation=await saveAllocation(db,logistics,String(result.request.id),{
        version:0,approval_instance_id:result.approval_instance.id,batch_id:plan.batches[0].id,
        details:{transport_mode:'INTERNAL',vehicle_id:vehicle.id,driver_id:driver.id,scheduled_start:start.toISOString(),
          work_end:end.toISOString(),confirmed_arrival:start.toISOString(),buffer_minutes:0,permit_status:'NOT_REQUIRED',
          fleet_pricing:{origin:'Subang',rate_version:rates.version,tonnage:'1',additional_addresses:0,attendants:0}},
      });
      const cost=await submitProjectFleetCost(db,logistics,String(result.request.id),{allocation_id:allocation.id,allocation_version:allocation.version});
      await decideProjectFleetCost(db,await actor('MANAGEMENT'),String(cost.id),{decision:'APPROVED',remarks:'Synthetic driver demo cost approval'});
      assigned=(await confirmAllocation(db,logistics,String(result.request.id),{allocation_id:allocation.id,version:allocation.version})).schedule;
    }
    const link=await createLink(db,logistics,String(assigned.id));
    await db.query('UPDATE pod_links SET expires_at=LEAST(expires_at,$2) WHERE id=$1',[link.id,expiresAt]);
    const secret=new URL(link.url).pathname.split('/').at(-1);
    check(/^[a-f0-9]{64}$/.test(secret),500,'Invalid demo link');
    cached.set(String(driver.id),{secret});
    return `/pod/${secret}`;
  } finally {await guard.query('SELECT pg_advisory_unlock(hashtext(current_schema()),7512404)').catch(()=>{});guard.release();}
}

export async function demoDriverAppLink(db,users,expiresAt,cached,now=Date.now()) {
  // Reuse the isolated fixture builder; never reset an earlier completed attempt.
  await demoDriverLink(db,users,expiresAt,cached,now);
  await db.query(`INSERT INTO driver_contacts(driver_id,phone_e164,updated_by) VALUES($1,$3,$2)
    ON CONFLICT(driver_id) DO UPDATE SET phone_e164=coalesce(driver_contacts.phone_e164,EXCLUDED.phone_e164)`,[users.DRIVER,users.LOGISTICS,'+6000'+String(users.DRIVER).padStart(8,'0')]);
  const link=await createLoginLink(db,{id:users.LOGISTICS,role:'LOGISTICS'},String(users.DRIVER));
  const secret=new URL(link.url).pathname.split('/').at(-1);
  const {hashToken}=await import('../auth.js');
  await db.query('UPDATE driver_login_links SET expires_at=LEAST(expires_at,$2) WHERE token_hash=$1',[hashToken(secret),expiresAt]);
  return `/api/driver-login/${secret}`;
}
