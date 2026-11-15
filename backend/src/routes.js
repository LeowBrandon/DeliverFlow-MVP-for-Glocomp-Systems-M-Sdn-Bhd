import { podView, submitPod } from './services/podSubmission.js';
import { listAssigned, assignedDetail } from './services/driver.js';
import { Router } from 'express';
import { authenticate, allow } from './auth.js';
import { bodyObject, id, text, number, driverPhone } from './validation.js';
import { submit, detail, decide, schedule, transaction, CONFIG_LOCK, correctRequest, undoSchedule } from './services/deliveries.js';
import { saveConfiguration, savePricing, audit } from './services/configuration.js';
import { availability, createTrip, assignTrip, cancelTrip } from './services/trips.js';
import { check } from './errors.js';
import { editResource, resourceList, resourceStatus } from './services/resources.js';
import { createLink, revokeLink } from './services/podLinks.js';
import { businessDetails,saveBusinessDetail } from './services/businessDetails.js';
import { managementReportRouter } from './managementReportRoutes.js';
import { driverContactStore, saveDriverPhone } from './services/driverContacts.js';
import express from 'express';
import { listMedia, readMedia } from './services/podMedia.js';
import { renderPodPage } from './services/podPage.js';
import { readFile } from 'node:fs/promises';
import { saveUpload, deleteUpload, PHOTO_LIMIT_BYTES, VIDEO_LIMIT_BYTES } from './services/podUploads.js';
import { createLoginLink, redeemLoginLink, logout, revokeAllSessions } from './services/driverLogin.js';
import { setSessionCookie, clearSessionCookie, readSessionCookie, requireSameOrigin, driverSession } from './middleware/driverSession.js';
import { podViewForSchedule, submitPodForSchedule } from './services/podSubmission.js';
import { saveUploadForSchedule, deleteUploadForSchedule } from './services/podUploads.js';
import { renderDriverDeliveryPage } from './services/driverPage.js';

export function apiRouter(pool, insightService) {
  const router = Router();
    router.get('/api/pod/:secret', async (req, res) => res.json(await podView(pool, req.params.secret)));
  router.get('/pod/:secret', async (req, res) => {
    const page = await renderPodPage(pool, req.params.secret);
    res.status(page.status).type('html').send(page.html);
  });

    router.get('/driver-manifest.webmanifest', async (req, res) => {
    res.type('application/manifest+json').send(await readFile('public/driver-manifest.webmanifest', 'utf8'));
  });

  router.post('/pod/:secret/submit', async (req, res) => res.json(await submitPod(pool, req.params.secret, req.body)));
  const podRaw = express.raw({type: () => true, limit: `${Math.ceil(VIDEO_LIMIT_BYTES / 1024 / 1024)}mb`});
  router.post('/pod/:secret/photos', podRaw, async (req, res) => res.status(201).json(await saveUpload(pool, req.params.secret, req.body)));
  router.post('/pod/:secret/videos', podRaw, async (req, res) => res.status(201).json(await saveUpload(pool, req.params.secret, req.body)));
    router.get('/pod-manifest.webmanifest', async (req, res) => {
    res.type('application/manifest+json').send(await readFile('public/pod-manifest.webmanifest', 'utf8'));
  });
    const own = (req, res, next) => {
    pool.query('SELECT id FROM delivery_schedules WHERE id=$1 AND driver_id=$2',
      [id(req.params.id), req.driver.driver_id])
      .then(r => { check(r.rowCount, 404, 'Delivery not found'); next(); })
      .catch(next);
  };
  router.get('/driver/deliveries/:id/pod', driverSession(pool), own, async (req, res) =>
    res.json(await podViewForSchedule(pool, id(req.params.id))));
  router.post('/driver/deliveries/:id/media', driverSession(pool), requireSameOrigin, own, podRaw,
    async (req, res) => res.status(201).json(await saveUploadForSchedule(pool, id(req.params.id), req.body)));
  router.delete('/driver/deliveries/:id/media/:mid', driverSession(pool), requireSameOrigin, own,
    async (req, res) => res.json(await deleteUploadForSchedule(pool, id(req.params.id), id(req.params.mid))));
  router.post('/driver/deliveries/:id/submit', driverSession(pool), requireSameOrigin, own,
    async (req, res) => res.json(await submitPodForSchedule(pool, id(req.params.id), req.body)));

  router.get('/pod-sw.js', async (req, res) => {
    res.type('application/javascript').set('Service-Worker-Allowed', '/api/pod').send(await readFile('public/pod-sw.js', 'utf8'));
  });
  router.delete('/pod/:secret/photos/:id', async (req, res) => res.json(await deleteUpload(pool, req.params.secret, id(req.params.id))));
    // --- Driver account login (the cookie is the credential; no bearer token) ---
  router.get('/driver-login/:secret', async (req, res) => {
    const s = await redeemLoginLink(pool, req.params.secret);
    setSessionCookie(res, s.token, s.expires_in_days * 86400);
    res.redirect(302, '/api/driver-app/');
  });
  router.post('/driver/logout', requireSameOrigin, async (req, res) => {
    await logout(pool, readSessionCookie(req));
    clearSessionCookie(res);
    res.json({logged_out: true});
  });
  router.get('/driver/me', driverSession(pool), (req, res) =>
    res.json({driver_id: req.driver.driver_id, full_name: req.driver.full_name}));
    router.get('/driver/deliveries', driverSession(pool), async (req, res) => {
    const tab = ['today', 'upcoming', 'history'].includes(req.query.tab) ? req.query.tab : 'today';
    res.json(await listAssigned(pool, {id: req.driver.driver_id}, tab));
  });
  router.get('/driver/deliveries/:id', driverSession(pool), async (req, res) =>
    res.json(await assignedDetail(pool, {id: req.driver.driver_id}, id(req.params.id))));
  router.get('/driver-app', async (req, res) => {
    res.type('html').send(await readFile('public/driver.html', 'utf8'));
  });
  for (const name of ['driver-icon-192.png', 'driver-icon-512.png', 'driver-icon-maskable.png', 'apple-touch-icon.png']) {
    router.get('/' + name, async (req, res) => res.type('png').send(await readFile(`public/${name}`)));
  }
  router.get('/driver-sw.js', async (req, res) =>
    res.type('application/javascript').set('Service-Worker-Allowed', '/api/').send(await readFile('public/driver-sw.js', 'utf8')));

  // --- end driver account login ---
  router.use(authenticate(pool));
    router.post('/drivers/:id/login-link', allow('LOGISTICS', 'MANAGEMENT', 'ADMIN'),
    async (req, res) => res.status(201).json(await createLoginLink(pool, req.user, id(req.params.id))));
  router.post('/drivers/:id/revoke-sessions', allow('LOGISTICS', 'MANAGEMENT', 'ADMIN'),
    async (req, res) => res.json(await revokeAllSessions(pool, req.user, id(req.params.id))));
    router.get('/schedules/:id/media', allow('LOGISTICS', 'MANAGEMENT', 'ADMIN'), async (req, res) => res.json(await listMedia(pool, id(req.params.id))));
  router.get('/pod-media/:id', allow('LOGISTICS', 'MANAGEMENT', 'ADMIN'), async (req, res) => {
    const media = await readMedia(pool, id(req.params.id));
    res.set('Content-Disposition', 'inline').type(media.mime).send(media.bytes);
  });
  router.get('/me', (req, res) => res.json(req.user));
  router.use('/reports/management', allow('MANAGEMENT', 'ADMIN'), managementReportRouter(pool, insightService));
  router.get('/business-details',allow('SALES','PROCUREMENT','PRODUCT','LOGISTICS','MANAGEMENT','ADMIN'),async(req,res)=>res.json(await businessDetails(pool)));
  router.get('/availability', allow('SALES', 'PROCUREMENT', 'PRODUCT', 'LOGISTICS', 'MANAGEMENT', 'ADMIN'), async (req, res) =>
    res.json(await availability(pool, req.query, ['LOGISTICS','MANAGEMENT','ADMIN'].includes(req.user.role))));
  router.post('/trips', allow('LOGISTICS','MANAGEMENT','ADMIN'), async (req,res) => res.status(201).json(await createTrip(pool,req.user,req.body)));
  router.post('/trips/:id/cancel', allow('LOGISTICS','MANAGEMENT','ADMIN'), async (req,res) => res.json(await cancelTrip(pool,req.user,id(req.params.id),req.body)));
  router.post('/requests/:id/trip', allow('LOGISTICS','MANAGEMENT','ADMIN'), async (req,res) => res.status(201).json(await assignTrip(pool,req.user,id(req.params.id),req.body)));
  router.post('/requests', allow('SALES', 'PROCUREMENT', 'PRODUCT'), async (req, res) => {
    const result = await submit(pool, req.user, req.body);
    const {pricing_snapshot, policy_snapshot, ...request} = result.request;
    res.status(201).json({...result, request});
  });
  router.get('/requests', allow('SALES', 'PROCUREMENT', 'PRODUCT', 'LOGISTICS', 'MANAGEMENT', 'ADMIN'), async (req, res) => {
    const after = req.query.after === undefined ? '0' : id(req.query.after);
    const limit = req.query.limit === undefined ? 50 : Number(req.query.limit);
    number(limit, 'limit', 1, 100, 0);
    const own = ['SALES', 'PROCUREMENT', 'PRODUCT'].includes(req.user.role);
    const rows = (await pool.query(`SELECT id,requested_by,customer_name,delivery_type,to_char(requested_date,'YYYY-MM-DD') AS requested_date,preferred_run,status,estimated_cost_rm,created_at
      FROM delivery_requests WHERE id>$1 AND ($2::bigint IS NULL OR requested_by=$2) ORDER BY id LIMIT $3`, [after, own ? req.user.id : null, limit])).rows;
    res.json({requests: rows, next_after: rows.length === limit ? rows.at(-1).id : null});
  });
  router.get('/requests/:id', allow('SALES', 'PROCUREMENT', 'PRODUCT', 'LOGISTICS', 'MANAGEMENT', 'ADMIN'), async (req, res) => res.json(await detail(pool, req.user, id(req.params.id))));
  router.post('/requests/:id/correct', allow('SALES','PROCUREMENT','PRODUCT','LOGISTICS','MANAGEMENT','ADMIN'), async(req,res)=>{
    const result=await correctRequest(pool,req.user,id(req.params.id),req.body);
    const {pricing_snapshot,policy_snapshot,...request}=result.request;
    res.json({...result,request});
  });
  router.post('/schedules/:id/undo', allow('LOGISTICS','MANAGEMENT','ADMIN'), async(req,res)=>res.json(await undoSchedule(pool,req.user,id(req.params.id),req.body)));
  router.post('/requests/:id/approvals/:stepId', allow('LOGISTICS', 'MANAGEMENT', 'ADMIN'), async (req, res) => {
    bodyObject(req.body, ['decision', 'remarks']);
    res.json(await decide(pool, req.user, id(req.params.id), id(req.params.stepId), req.body));
  });
  router.post('/requests/:id/schedule', allow('LOGISTICS', 'MANAGEMENT', 'ADMIN'), async (req, res) => res.status(201).json(await schedule(pool, req.user, id(req.params.id), req.body)));
  router.get('/vehicles', allow('LOGISTICS', 'MANAGEMENT', 'ADMIN'), async (req, res) => res.json((await pool.query('SELECT * FROM vehicles ORDER BY id')).rows));
  router.get('/drivers', allow('LOGISTICS', 'MANAGEMENT', 'ADMIN'), async (req, res) => {
    const store = await driverContactStore(pool);
    res.json((await pool.query(`SELECT u.id,u.full_name,u.preferred_name,c.${store.phone} AS phone_number FROM app_users u
      LEFT JOIN ${store.table} c ON c.${store.driver}=u.id WHERE u.role='DRIVER' AND u.is_active=TRUE ORDER BY u.id`)).rows);
  });
  router.get('/schedules', allow('LOGISTICS', 'MANAGEMENT', 'ADMIN'), async (req, res) => {
    const after = req.query.after === undefined ? '0' : id(req.query.after);
    res.json((await pool.query('SELECT * FROM delivery_schedules WHERE id>$1 ORDER BY id LIMIT 100', [after])).rows);
  });
  const manageResources = allow('LOGISTICS', 'MANAGEMENT', 'ADMIN');
  router.get('/config/drivers',manageResources,async(req,res)=>res.json(await resourceList(pool)));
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
  router.get('/driver/deliveries', allow('DRIVER'), async (req, res) => res.json(await listAssigned(pool, req.user)));
  router.get('/driver/deliveries/:id', allow('DRIVER'), async (req, res) => res.json(await assignedDetail(pool, req.user, id(req.params.id))));
    router.get('/driver/deliveries/:id/page', driverSession(pool), own, async (req, res) => {
    const page = await renderDriverDeliveryPage(pool, id(req.params.id));
    res.status(page.status).type('html').send(page.html);
  });

  router.post('/schedules/:id/pod-link', allow('LOGISTICS', 'MANAGEMENT', 'ADMIN'), async (req, res) => res.status(201).json(await createLink(pool, req.user, id(req.params.id))));
  router.delete('/schedules/:id/pod-link', allow('LOGISTICS', 'MANAGEMENT', 'ADMIN'), async (req, res) => res.json(await revokeLink(pool, id(req.params.id))));
  router.use('/config', allow('MANAGEMENT', 'ADMIN'));
  router.get('/config/business-details',async(req,res)=>res.json(await businessDetails(pool,true)));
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
