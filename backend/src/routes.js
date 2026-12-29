import {outsourcingQuoteRouter} from './outsourcingQuoteRoutes.js';
import {fleetRateCard,saveFleetRateCard,estimateOwnFleet,fleetPricingInput} from './services/ownFleetRates.js';
import {projectFleetCostList,submitProjectFleetCost,decideProjectFleetCost} from './services/projectFleetCosts.js';
import {deliveryRecords} from './services/deliveryRecords.js';
import {actualCostDetail,saveActualCost} from './services/actualCosts.js';
import {driverAppRouter} from './driverAppRoutes.js';
import {carrierPodRouter} from './carrierPodRoutes.js';
import {requestImportRouter} from './requestImportRoutes.js';
import {publishDepartureStatus,departureStatusHistory} from './services/departureStatus.js';
import { Router } from 'express';
import {correctScheduleResources,requestScheduleRelease,scheduleChangeList,decideScheduleRelease} from './services/scheduleChanges.js';
import { authenticate, allow } from './auth.js';
import { bodyObject, id, text, number, driverPhone } from './validation.js';
import { submit, detail, decide, schedule, transaction, CONFIG_LOCK, correctRequest, undoSchedule, savePackaging } from './services/deliveries.js';
import { saveConfiguration, savePricing, audit } from './services/configuration.js';
import { availability, createTrip, assignTrip, cancelTrip } from './services/trips.js';
import { check } from './errors.js';
import { editResource, reportVehicleBreakdown, resourceList, resourceStatus, saveDriverWorkingHours } from './services/resources.js';
import { businessDetails,saveBusinessDetail,saveLocality,deleteLocality } from './services/businessDetails.js';
import { managementReportRouter } from './managementReportRoutes.js';
import { driverContactStore, saveDriverPhone } from './services/driverContacts.js';
import {listUsers,createUser,changeUser,userHistory} from './services/users.js';
import {reviewPriority} from './services/priorityReview.js';
import {saveBatchPlan,cancelUnusedBatchPlan,enrichRequests} from './services/batches.js';
import {podApiRouter} from './podRoutes.js';
import {listAssigned,assignedDetail} from './services/driver.js';
import {createLink,revokeLink} from './services/podLinks.js';
import {listMedia,readMedia} from './services/podMedia.js';
import {allocationDetail,saveAllocation,confirmAllocation,confirmSharedAllocation,regeneratePreview} from './services/allocations.js';

export function apiRouter(pool, insightService) {
  const router = Router();
  router.use('/pod',podApiRouter(pool));
  router.use(driverAppRouter(pool));
  router.use(authenticate(pool));
  router.use(carrierPodRouter(pool));
  router.use(outsourcingQuoteRouter(pool));
  router.get('/schedules/:id/actual-cost',allow('LOGISTICS','MANAGEMENT','ADMIN'),async(req,res)=>res.json(await actualCostDetail(pool,req.user,id(req.params.id))));
  router.put('/schedules/:id/actual-cost',allow('LOGISTICS'),async(req,res)=>res.json(await saveActualCost(pool,req.user,id(req.params.id),req.body)));
  router.use('/request-imports',requestImportRouter(pool));
  router.get('/driver/deliveries',allow('DRIVER'),async(req,res)=>res.json(await listAssigned(pool,req.user)));
  router.get('/driver/deliveries/:id',allow('DRIVER'),async(req,res)=>res.json(await assignedDetail(pool,req.user,id(req.params.id))));
  router.post('/schedules/:id/pod-link',allow('LOGISTICS','MANAGEMENT','ADMIN'),async(req,res)=>res.status(201).json(await createLink(pool,req.user,id(req.params.id))));
  router.delete('/schedules/:id/pod-link',allow('LOGISTICS','MANAGEMENT','ADMIN'),async(req,res)=>res.json(await revokeLink(pool,id(req.params.id))));
  router.get('/schedules/:id/media',allow('LOGISTICS','MANAGEMENT','ADMIN'),async(req,res)=>res.json(await listMedia(pool,id(req.params.id))));
  router.get('/pod-media/:id',allow('LOGISTICS','MANAGEMENT','ADMIN'),async(req,res)=>{const media=await readMedia(pool,id(req.params.id));res.set({'Content-Disposition':'inline','Content-Security-Policy':"sandbox; default-src 'none'",'X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin'}).type(media.mime).send(media.bytes)});
  router.get('/notifications',allow('SALES','PROCUREMENT','PRODUCT','LOGISTICS','MANAGEMENT','ADMIN'),async(req,res)=>{const after=req.query.after===undefined?'0':id(req.query.after);res.json((await pool.query('SELECT id,delivery_request_id,pod_submission_id,order_snapshot,created_at FROM completion_notifications WHERE recipient_id=$1 AND id>$2 ORDER BY id LIMIT 100',[req.user.id,after])).rows)});
  router.get('/status-notifications',allow('SALES','PROCUREMENT','PRODUCT','LOGISTICS','MANAGEMENT','ADMIN'),async(req,res)=>{
    bodyObject(req.query,[]);
    res.set('Cache-Control','no-store').json((await pool.query(`SELECT n.id,n.delivery_request_id,n.event_type,n.order_snapshot,n.details,n.created_at
      FROM request_status_notifications n JOIN delivery_requests r ON r.id=n.delivery_request_id
      WHERE n.recipient_id=$1 AND (r.requested_by=$1 OR $2 IN ('LOGISTICS','MANAGEMENT','ADMIN'))
      AND (n.event_type NOT IN ('COST_APPROVED','COST_REJECTED') OR $2='LOGISTICS')
      ORDER BY n.id DESC LIMIT 100`,[req.user.id,req.user.role])).rows);
  });
  router.get('/request-updates',allow('SALES','PROCUREMENT','PRODUCT','LOGISTICS','MANAGEMENT','ADMIN'),async(req,res)=>{
    bodyObject(req.query,[]);
    res.set('Cache-Control','no-store').json((await pool.query('SELECT id,delivery_request_id,actor_id,actor_name,actor_role,amendment_type,reason,order_snapshot,changes,created_at FROM request_amendment_notifications WHERE recipient_id=$1 ORDER BY id DESC LIMIT 100',[req.user.id])).rows);
  });
  router.get('/me', (req, res) => res.json(req.user));
  router.put('/requests/:id/batches',allow('LOGISTICS'),async(req,res)=>res.json(await saveBatchPlan(pool,req.user,id(req.params.id),req.body)));
  router.delete('/requests/:id/batches',allow('LOGISTICS'),async(req,res)=>res.json(await cancelUnusedBatchPlan(pool,req.user,id(req.params.id),req.body)));
  router.get('/requests/:id/allocation',allow('LOGISTICS','MANAGEMENT','ADMIN'),async(req,res)=>res.json(await allocationDetail(pool,req.user,id(req.params.id))));
  router.put('/requests/:id/allocation',allow('LOGISTICS','MANAGEMENT','ADMIN'),async(req,res)=>res.json(await saveAllocation(pool,req.user,id(req.params.id),req.body)));
  router.post('/requests/:id/allocation/confirm',allow('LOGISTICS','MANAGEMENT','ADMIN'),async(req,res)=>res.status(201).json(await confirmAllocation(pool,req.user,id(req.params.id),req.body)));
  router.post('/requests/:id/trip-allocation',allow('LOGISTICS','MANAGEMENT','ADMIN'),async(req,res)=>res.status(201).json(await confirmSharedAllocation(pool,req.user,id(req.params.id),req.body)));
  router.post('/schedules/:id/notification-preview',allow('LOGISTICS','MANAGEMENT','ADMIN'),async(req,res)=>{bodyObject(req.body,['replace_link']);check(req.body.replace_link===true,400,'Confirm replacement of the previous link');res.status(201).json(await regeneratePreview(pool,req.user,id(req.params.id)))});
  router.get('/config/users',allow('ADMIN'),async(req,res)=>res.json(await listUsers(pool,req.user,req.query.after ?? '0')));
  router.post('/config/users',allow('ADMIN'),async(req,res)=>res.status(201).json(await createUser(pool,req.user,req.body)));
  router.put('/config/users/:id',allow('ADMIN'),async(req,res)=>res.json(await changeUser(pool,req.user,id(req.params.id),'profile',req.body)));
  router.patch('/config/users/:id/role',allow('ADMIN'),async(req,res)=>res.json(await changeUser(pool,req.user,id(req.params.id),'role',req.body)));
  router.patch('/config/users/:id/status',allow('ADMIN'),async(req,res)=>res.json(await changeUser(pool,req.user,id(req.params.id),'status',req.body)));
  router.get('/config/users/:id/history',allow('ADMIN'),async(req,res)=>res.json(await userHistory(pool,req.user,id(req.params.id))));
  router.use('/reports/management', allow('MANAGEMENT', 'ADMIN'), managementReportRouter(pool, insightService));
  router.get('/business-details',allow('SALES','PROCUREMENT','PRODUCT','LOGISTICS','MANAGEMENT','ADMIN'),async(req,res)=>res.json(await businessDetails(pool)));
  router.get('/availability', allow('SALES', 'PROCUREMENT', 'PRODUCT', 'LOGISTICS', 'MANAGEMENT', 'ADMIN'), async (req, res) =>
    res.set('Cache-Control','no-store').json(await availability(pool, req.query, ['LOGISTICS','MANAGEMENT','ADMIN'].includes(req.user.role))));
  router.put('/availability/status',allow('LOGISTICS','MANAGEMENT'),async(req,res)=>res.json(await publishDepartureStatus(pool,req.user,req.body)));
  router.get('/availability/status/history',allow('LOGISTICS','MANAGEMENT','ADMIN'),async(req,res)=>res.set('Cache-Control','no-store').json(await departureStatusHistory(pool,req.query)));
  router.post('/trips', allow('LOGISTICS','MANAGEMENT','ADMIN'), async (req,res) => res.status(201).json(await createTrip(pool,req.user,req.body)));
  router.post('/trips/:id/cancel', allow('LOGISTICS','MANAGEMENT','ADMIN'), async (req,res) => res.json(await cancelTrip(pool,req.user,id(req.params.id),req.body)));
  router.post('/requests/:id/trip', allow('LOGISTICS','MANAGEMENT','ADMIN'), async (req,res) => res.status(201).json(await assignTrip(pool,req.user,id(req.params.id),req.body)));
  router.post('/requests', allow('SALES', 'PROCUREMENT', 'PRODUCT'), async (req, res) => {
    const result = await submit(pool, req.user, req.body);
    const {pricing_snapshot, policy_snapshot, ...request} = result.request;
    res.status(201).json({...result, request});
  });
  router.get('/delivery-records',allow('SALES','PROCUREMENT','PRODUCT','LOGISTICS','MANAGEMENT','ADMIN'),async(req,res)=>res.json(await deliveryRecords(pool,req.user,req.query)));
  router.get('/requests', allow('SALES', 'PROCUREMENT', 'PRODUCT', 'LOGISTICS', 'MANAGEMENT', 'ADMIN'), async (req, res) => {
    const after = req.query.after === undefined ? '0' : id(req.query.after);
    const limit = req.query.limit === undefined ? 50 : Number(req.query.limit);
    number(limit, 'limit', 1, 100, 0);
    const search=req.query.q==null || req.query.q==='' ? '' : text(req.query.q,'Search',100);
    const own = ['SALES', 'PROCUREMENT', 'PRODUCT'].includes(req.user.role);
    const rows = (await pool.query(`SELECT id,requested_by,so_number,po_number,po_numbers,customer_name,delivery_address,delivery_zone,delivery_type,to_char(requested_date,'YYYY-MM-DD') AS requested_date,preferred_run,status,priority,urgency,estimated_cost_rm,created_at
      FROM delivery_requests WHERE id>$1 AND ($2::bigint IS NULL OR requested_by=$2) AND ($4='' OR strpos(lower(concat_ws(' ',customer_name,delivery_address,delivery_zone,so_number,po_number,array_to_string(po_numbers,' '),id::text,'DF-'||lpad(id::text,4,'0'))),lower($4))>0 OR EXISTS(SELECT 1 FROM delivery_batches b WHERE b.delivery_request_id=delivery_requests.id AND b.status='OPEN' AND strpos(lower(b.do_number),lower($4))>0)) ORDER BY id LIMIT $3`, [after, own ? req.user.id : null, limit,search])).rows;
    res.json({requests: await enrichRequests(pool,rows), next_after: rows.length === limit ? rows.at(-1).id : null});
  });
  router.get('/requests/:id', allow('SALES', 'PROCUREMENT', 'PRODUCT', 'LOGISTICS', 'MANAGEMENT', 'ADMIN'), async (req, res) => res.json(await detail(pool, req.user, id(req.params.id))));
  router.put('/requests/:id/priority',allow('LOGISTICS','MANAGEMENT'),async(req,res)=>res.json(await reviewPriority(pool,req.user,id(req.params.id),req.body)));
  router.put('/requests/:id/packaging', allow('LOGISTICS'), async (req,res) => res.json(await savePackaging(pool,req.user,id(req.params.id),req.body)));
  router.post('/requests/:id/correct', allow('SALES','PROCUREMENT','PRODUCT','LOGISTICS','MANAGEMENT','ADMIN'), async(req,res)=>{
    const result=await correctRequest(pool,req.user,id(req.params.id),req.body);
    const {pricing_snapshot,policy_snapshot,...request}=result.request;
    res.json({...result,request});
  });
  router.put('/schedules/:id/resources',allow('LOGISTICS'),async(req,res)=>res.json(await correctScheduleResources(pool,req.user,id(req.params.id),req.body)));
  router.post('/schedules/:id/change-requests',allow('LOGISTICS','MANAGEMENT','ADMIN'),async(req,res)=>res.status(201).json(await requestScheduleRelease(pool,req.user,id(req.params.id),req.body)));
  router.get('/schedule-changes',allow('LOGISTICS','MANAGEMENT','ADMIN'),async(req,res)=>res.json(await scheduleChangeList(pool,req.user,req.query.request_id===undefined?null:id(req.query.request_id))));
  router.post('/schedule-changes/:id/decision',allow('MANAGEMENT'),async(req,res)=>res.json(await decideScheduleRelease(pool,req.user,id(req.params.id),req.body)));
  router.post('/schedules/:id/undo', allow('LOGISTICS','MANAGEMENT','ADMIN'), async(req,res)=>res.json(await undoSchedule(pool,req.user,id(req.params.id),req.body)));
  router.post('/requests/:id/approvals/:stepId', allow('LOGISTICS', 'MANAGEMENT', 'ADMIN'), async (req, res) => {
    bodyObject(req.body, ['decision', 'remarks']);
    res.json(await decide(pool, req.user, id(req.params.id), id(req.params.stepId), req.body));
  });
  router.post('/requests/:id/schedule', allow('LOGISTICS', 'MANAGEMENT', 'ADMIN'), async (req, res) => res.status(201).json(await schedule(pool, req.user, id(req.params.id), req.body)));
  router.get('/vehicles', allow('LOGISTICS', 'MANAGEMENT', 'ADMIN'), async (req, res) => res.json((await pool.query('SELECT * FROM vehicles ORDER BY id')).rows));
  router.get('/drivers', allow('LOGISTICS', 'MANAGEMENT', 'ADMIN'), async (req, res) => {
    const store = await driverContactStore(pool);
    res.json((await pool.query(`SELECT u.id,u.full_name,u.preferred_name,u.driver_working_hours,c.${store.phone} AS phone_number FROM app_users u
      LEFT JOIN ${store.table} c ON c.${store.driver}=u.id WHERE u.role='DRIVER' AND u.is_active=TRUE ORDER BY u.id`)).rows);
  });
  router.get('/schedules', allow('LOGISTICS', 'MANAGEMENT', 'ADMIN'), async (req, res) => {
    const after = req.query.after === undefined ? '0' : id(req.query.after);
    res.json((await pool.query('SELECT * FROM delivery_schedules WHERE id>$1 ORDER BY id LIMIT 100', [after])).rows);
  });
  const manageResources = allow('LOGISTICS', 'MANAGEMENT', 'ADMIN');
  router.get('/project-fleet-costs',manageResources,async(req,res)=>res.json(await projectFleetCostList(pool,req.user,req.query)));
  router.post('/requests/:id/project-fleet-costs',allow('LOGISTICS'),async(req,res)=>res.status(201).json(await submitProjectFleetCost(pool,req.user,id(req.params.id),req.body)));
  router.post('/project-fleet-costs/:id/decision',allow('MANAGEMENT'),async(req,res)=>res.json(await decideProjectFleetCost(pool,req.user,id(req.params.id),req.body)));
  router.get('/fleet-rates',manageResources,async(req,res)=>res.json(await fleetRateCard(pool)));
  router.put('/config/fleet-rates',allow('MANAGEMENT','ADMIN'),async(req,res)=>res.json(await saveFleetRateCard(pool,req.user,req.body)));
  router.post('/requests/:id/fleet-estimate',manageResources,async(req,res)=>{
    const request=(await pool.query('SELECT destination_region FROM delivery_requests WHERE id=$1',[id(req.params.id)])).rows[0];
    check(request,404,'Request not found');
    res.json(await estimateOwnFleet(pool,request.destination_region,fleetPricingInput(req.body)));
  });
  router.post('/config/vehicles/:id/breakdowns',allow('LOGISTICS'),async(req,res)=>{
    res.status(201).json(await reportVehicleBreakdown(pool,req.user,id(req.params.id),req.body));
  });
  router.get('/config/drivers',manageResources,async(req,res)=>res.json(await resourceList(pool)));
  router.put('/config/drivers/:id/working-hours',allow('LOGISTICS'),async(req,res)=>{
    res.json(await saveDriverWorkingHours(pool,req.user,id(req.params.id),req.body));
  });
  for(const [path,kind] of [['vehicles','vehicle'],['drivers','driver']]) {
    router.put(`/config/${path}/:id`,manageResources,async(req,res)=>res.json(await editResource(pool,req.user,kind,id(req.params.id),req.body)));
    router.patch(`/config/${path}/:id/status`,manageResources,async(req,res)=>res.json(await resourceStatus(pool,req.user,kind,id(req.params.id),req.body)));
  }
  router.post('/config/drivers', manageResources, async (req, res) => {
    bodyObject(req.body, ['full_name', 'email', 'phone_number']);
    const name = text(req.body.full_name, 'full_name', 150);
    const email = text(req.body.email, 'email', 255).toLowerCase();
    const phone = driverPhone(req.body.phone_number);
    check(/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email), 400, 'Enter a valid email address');
    const driver = await transaction(pool, async db => {
      await db.query('SELECT pg_advisory_xact_lock($1)', [CONFIG_LOCK]);
      check(!(await db.query('SELECT 1 FROM app_users WHERE lower(email)=$1', [email])).rowCount, 409, 'An account already uses this email address');
      // Role and active status are server-controlled; this endpoint cannot create privileged users.
      const saved = (await db.query(`INSERT INTO app_users(full_name,email,role,is_active)
        VALUES ($1,$2,'DRIVER',TRUE) RETURNING id,full_name,email,role,is_active`, [name,email])).rows[0];
      await saveDriverPhone(db,saved.id,phone,req.user.id);
      const driver = {...saved, phone_number: phone};
      await audit(db, req.user, 'driver', saved.id, null, driver);
      return driver;
    });
    res.status(201).json(driver);
  });
  router.post('/config/vehicles', manageResources, async (req, res) => {
    bodyObject(req.body, ['plate_number', 'vehicle_type', 'max_load_kg']);
    const plate = text(req.body.plate_number, 'plate_number', 30);
    const type = text(req.body.vehicle_type, 'vehicle_type', 50);
    const capacity = number(req.body.max_load_kg, 'max_load_kg', 0.01, 99999999.99);
    const vehicle = await transaction(pool, async db => {
      await db.query('SELECT pg_advisory_xact_lock($1)', [CONFIG_LOCK]);
      const saved = (await db.query('INSERT INTO vehicles(plate_number,vehicle_type,max_load_kg) VALUES ($1,$2,$3) RETURNING *', [plate, type, capacity])).rows[0];
      await audit(db, req.user, 'vehicle', saved.id, null, saved);
      return saved;
    });
    res.status(201).json(vehicle);
  });
  router.use('/config', allow('MANAGEMENT', 'ADMIN'));
  router.get('/config/business-details',async(req,res)=>res.json(await businessDetails(pool,true)));
  router.post('/config/business-details/localities',async(req,res)=>res.status(201).json(await saveLocality(pool,req.user,null,req.body)));
  router.put('/config/business-details/localities/:id',async(req,res)=>res.json(await saveLocality(pool,req.user,id(req.params.id),req.body)));
  router.delete('/config/business-details/localities/:id',async(req,res)=>{bodyObject(req.body ?? {},[]);res.json(await deleteLocality(pool,req.user,id(req.params.id)))});
  router.post('/config/business-details/:kind',async(req,res)=>res.status(201).json(await saveBusinessDetail(pool,req.user,req.params.kind,null,req.body)));
  router.put('/config/business-details/:kind/:key',async(req,res)=>res.json(await saveBusinessDetail(pool,req.user,req.params.kind,req.params.key,req.body)));
  router.get('/config/availability',async(req,res)=>res.json((await pool.query('SELECT * FROM delivery_availability_settings WHERE id=TRUE')).rows[0]));
  router.put('/config/availability',async(req,res)=>{
    bodyObject(req.body,['limited_load_percent','limited_stops']);
    const percent=number(req.body.limited_load_percent,'limited_load_percent',0,100,0);
    const stops=number(req.body.limited_stops,'limited_stops',0,1000,0);
    const saved=await transaction(pool,async db=>{
      await db.query('SELECT pg_advisory_xact_lock($1)',[CONFIG_LOCK]);
      const before=(await db.query('SELECT * FROM delivery_availability_settings WHERE id=TRUE FOR UPDATE')).rows[0];
      const after=(await db.query('UPDATE delivery_availability_settings SET limited_load_percent=$1,limited_stops=$2,updated_by=$3,updated_at=NOW() WHERE id=TRUE RETURNING *',[percent,stops,req.user.id])).rows[0];
      await audit(db,req.user,'availability','default',before,after);
      return after;
    });
    res.json(saved);
  });
  for (const [kind, table] of [['workflows', 'approval_workflows'], ['policies', 'business_policy_rules']]) {
    router.get(`/config/${kind}`, async (req, res) => {
      const rows = (await pool.query(`SELECT * FROM ${table} ORDER BY priority,id`)).rows;
      if (kind === 'workflows') for (const row of rows) row.steps = (await pool.query('SELECT step_order,approver_role,is_required FROM approval_workflow_steps WHERE workflow_id=$1 AND retired=FALSE ORDER BY step_order,id', [row.id])).rows;
      res.json(rows);
    });
    router.post(`/config/${kind}`, async (req, res) => res.status(201).json(await saveConfiguration(pool, req.user, kind, null, req.body)));
    router.put(`/config/${kind}/:id`, async (req, res) => res.json(await saveConfiguration(pool, req.user, kind, id(req.params.id), req.body)));
  }
  router.get('/config/pricing', async (req, res) => res.json((await pool.query('SELECT * FROM delivery_pricing ORDER BY delivery_type')).rows));
  router.put('/config/pricing/:type', async (req, res) => res.json(await savePricing(pool, req.user, req.params.type, req.body)));
  router.get('/config/audit', async (req, res) => {
    const after = req.query.after === undefined ? '0' : id(req.query.after);
    res.json((await pool.query('SELECT * FROM configuration_audit_records WHERE id>$1 ORDER BY id LIMIT 100', [after])).rows);
  });
  return router;
}
