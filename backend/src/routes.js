import { podView, submitPod } from './services/podSubmission.js';
import { listAssigned, assignedDetail } from './services/driver.js';
import { Router } from 'express';
import { authenticate, allow } from './auth.js';
import { bodyObject, id, text, number } from './validation.js';
import { submit, detail, decide, schedule, transaction, CONFIG_LOCK } from './services/deliveries.js';
import { saveConfiguration, savePricing, audit } from './services/configuration.js';
import { createLink, revokeLink } from './services/podLinks.js';

export function apiRouter(pool) {
  const router = Router();
  router.get('/pod/:secret', async (req, res) => res.json(await podView(pool, req.params.secret)));
  router.post('/pod/:secret/submit', async (req, res) => res.json(await submitPod(pool, req.params.secret, req.body)));
  router.use(authenticate(pool));
  router.get('/me', (req, res) => res.json(req.user));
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
  router.post('/requests/:id/approvals/:stepId', allow('LOGISTICS', 'MANAGEMENT', 'ADMIN'), async (req, res) => {
    bodyObject(req.body, ['decision', 'remarks']);
    res.json(await decide(pool, req.user, id(req.params.id), id(req.params.stepId), req.body));
  });
  router.post('/requests/:id/schedule', allow('LOGISTICS', 'MANAGEMENT', 'ADMIN'), async (req, res) => res.status(201).json(await schedule(pool, req.user, id(req.params.id), req.body)));
  router.get('/vehicles', allow('LOGISTICS', 'MANAGEMENT', 'ADMIN'), async (req, res) => res.json((await pool.query('SELECT * FROM vehicles ORDER BY id')).rows));
  router.get('/drivers', allow('LOGISTICS', 'MANAGEMENT', 'ADMIN'), async (req, res) => res.json((await pool.query("SELECT id,full_name FROM app_users WHERE role='DRIVER' AND is_active=TRUE ORDER BY id")).rows));
  router.get('/schedules', allow('LOGISTICS', 'MANAGEMENT', 'ADMIN'), async (req, res) => {
    const after = req.query.after === undefined ? '0' : id(req.query.after);
    res.json((await pool.query('SELECT * FROM delivery_schedules WHERE id>$1 ORDER BY id LIMIT 100', [after])).rows);
  });
  router.get('/driver/deliveries', allow('DRIVER'), async (req, res) => res.json(await listAssigned(pool, req.user)));
  router.get('/driver/deliveries/:id', allow('DRIVER'), async (req, res) => res.json(await assignedDetail(pool, req.user, id(req.params.id))));
    router.post('/schedules/:id/pod-link', allow('LOGISTICS', 'MANAGEMENT', 'ADMIN'), async (req, res) => res.status(201).json(await createLink(pool, req.user, id(req.params.id))));
  router.delete('/schedules/:id/pod-link', allow('LOGISTICS', 'MANAGEMENT', 'ADMIN'), async (req, res) => res.json(await revokeLink(pool, id(req.params.id))));
  router.use('/config', allow('MANAGEMENT', 'ADMIN'));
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
  router.post('/config/vehicles', async (req, res) => {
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
  return router;
}
