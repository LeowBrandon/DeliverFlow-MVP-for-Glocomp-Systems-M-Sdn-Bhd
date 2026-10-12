import { check, HttpError } from '../errors.js';
import { requestInput, scheduleInput, text } from '../validation.js';
import { enforcePolicies } from './rules.js';
import { selectApprovalWorkflow } from './approvalRuleEngine.js';

export async function transaction(pool, work) {
  const db = await pool.connect();
  try { await db.query('BEGIN'); const result = await work(db); await db.query('COMMIT'); return result; }
  catch (error) { await db.query('ROLLBACK'); throw error; }
  finally { db.release(); }
}

// Lock shared by all submissions and exclusive for configuration writes.
// It prevents a request mixing old workflow steps with new policy/pricing values.
export const CONFIG_LOCK = 7512401;
export async function submit(pool, actor, body) {
  const input = requestInput(body);
  return transaction(pool, async db => {
    await db.query('SELECT pg_advisory_xact_lock_shared($1)', [CONFIG_LOCK]);
    const pricing = (await db.query('SELECT * FROM delivery_pricing WHERE delivery_type=$1', [input.delivery_type])).rows[0];
    check(pricing, 422, 'Management must configure pricing before submission');
    // PostgreSQL decimal arithmetic avoids binary floating-point currency errors.
    const cost = (await db.query('SELECT round($1::numeric + $2::numeric * $3::numeric,2) AS cost', [pricing.base_cost_rm, pricing.per_kg_rm, input.shipment_weight_kg])).rows[0].cost;
    check(Number(cost) <= 9999999999.99, 422, 'Calculated cost exceeds supported range');
    const facts = {...input, estimated_cost_rm: cost, requester_role: actor.role};
    const policies = (await db.query('SELECT * FROM business_policy_rules WHERE is_active=TRUE ORDER BY priority,id')).rows;
    enforcePolicies(policies, facts);
    let workflow;
    try { workflow = await selectApprovalWorkflow(facts, db); }
    catch (error) {
      if (['No matching approval workflow', 'Conflicting approval workflows', 'Workflow has no approval steps'].includes(error.message)) throw new HttpError(422, error.message);
      throw error;
    }
    check(workflow.steps.some(s => s.is_required), 422, 'Workflow needs a required approval step');
    const columns = Object.keys(input);
    const values = Object.values(input);
    const extra = [actor.id, cost, JSON.stringify(pricing), JSON.stringify(policies)];
    const request = (await db.query(`INSERT INTO delivery_requests (${columns.join(',')},requested_by,estimated_cost_rm,pricing_snapshot,policy_snapshot)
      VALUES (${[...values, ...extra].map((_, i) => `$${i + 1}`).join(',')}) RETURNING *`, [...values, ...extra])).rows[0];
    const instance = (await db.query(`INSERT INTO delivery_approval_instances(delivery_request_id,source_workflow_id,workflow_name_snapshot,conditions_snapshot)
      VALUES ($1,$2,$3,$4) RETURNING *`, [request.id, workflow.workflow_id, workflow.workflow_name, JSON.stringify(workflow.conditions)])).rows[0];
    const first = Math.min(...workflow.steps.filter(s => s.is_required).map(s => s.step_order));
    for (const step of workflow.steps) {
      await db.query(`INSERT INTO delivery_approval_instance_steps(approval_instance_id,step_order,approver_role,is_required,status)
        VALUES ($1,$2,$3,$4,$5)`, [instance.id, step.step_order, step.approver_role, step.is_required, !step.is_required ? 'SKIPPED' : step.step_order === first ? 'READY' : 'WAITING']);
    }
    return {request, approval_instance: instance};
  });
}

export function canRead(actor, request) {
  return ['LOGISTICS', 'MANAGEMENT', 'ADMIN'].includes(actor.role) || String(request.requested_by) === String(actor.id);
}
export async function detail(pool, actor, requestId) {
  return transaction(pool, async db => {
  await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  const request = (await db.query("SELECT *, to_char(requested_date,'YYYY-MM-DD') AS requested_date FROM delivery_requests WHERE id=$1", [requestId])).rows[0];
  check(request && canRead(actor, request), 404, 'Request not found');
  const instance = (await db.query('SELECT * FROM delivery_approval_instances WHERE delivery_request_id=$1', [requestId])).rows[0] ?? null;
  const steps = instance ? (await db.query('SELECT * FROM delivery_approval_instance_steps WHERE approval_instance_id=$1 ORDER BY step_order,id', [instance.id])).rows : [];
  const history = (await db.query('SELECT * FROM delivery_approval_records WHERE delivery_request_id=$1 ORDER BY decided_at,id', [requestId])).rows;
  const schedules = (await db.query('SELECT * FROM delivery_schedules WHERE delivery_request_id=$1 ORDER BY id', [requestId])).rows;
  // Policy and pricing configuration are restricted; callers see the authoritative result.
  const {policy_snapshot, pricing_snapshot, ...publicRequest} = request;
  return {request: publicRequest, approval_instance: instance, steps, history, schedules};
  });
}

export async function decide(pool, actor, requestId, stepId, body) {
  check(['APPROVED', 'REJECTED'].includes(body.decision), 400, 'decision must be APPROVED or REJECTED');
  const remarks = text(body.remarks, 'remarks', 2000, body.decision === 'REJECTED');
  return transaction(pool, async db => {
    const request = (await db.query('SELECT * FROM delivery_requests WHERE id=$1 FOR UPDATE', [requestId])).rows[0];
    check(request, 404, 'Request not found');
    check(String(request.requested_by) !== String(actor.id), 403, 'Self approval is forbidden');
    check(request.status === 'PENDING', 409, 'Request is not pending');
    const instance = (await db.query('SELECT * FROM delivery_approval_instances WHERE delivery_request_id=$1', [requestId])).rows[0];
    check(instance?.status === 'PENDING', 409, 'Approval instance is not pending');
    const step = (await db.query('SELECT * FROM delivery_approval_instance_steps WHERE id=$1 AND approval_instance_id=$2', [stepId, instance.id])).rows[0];
    check(step, 404, 'Approval step not found');
    check(step.approver_role === actor.role, 403, 'Only the snapshot approver role can decide this step');
    check(step.status === 'READY', 409, 'Step is not ready or was already decided');
    await db.query('UPDATE delivery_approval_instance_steps SET status=$2 WHERE id=$1', [step.id, body.decision]);
    await db.query(`INSERT INTO delivery_approval_records(delivery_request_id,approval_instance_step_id,decided_by,decision,remarks)
      VALUES ($1,$2,$3,$4,$5)`, [requestId, step.id, actor.id, body.decision, remarks]);
    let status = 'PENDING';
    if (body.decision === 'REJECTED') {
      status = 'REJECTED';
      await db.query("UPDATE delivery_approval_instance_steps SET status='SKIPPED' WHERE approval_instance_id=$1 AND status IN ('WAITING','READY')", [instance.id]);
    } else {
      const remaining = (await db.query("SELECT * FROM delivery_approval_instance_steps WHERE approval_instance_id=$1 AND is_required=TRUE AND status IN ('WAITING','READY') ORDER BY step_order,id", [instance.id])).rows;
      if (!remaining.length) status = 'APPROVED';
      else if (!remaining.some(s => s.status === 'READY')) await db.query("UPDATE delivery_approval_instance_steps SET status='READY' WHERE approval_instance_id=$1 AND step_order=$2 AND status='WAITING'", [instance.id, remaining[0].step_order]);
    }
    await db.query("UPDATE delivery_approval_instances SET status=$2::varchar,completed_at=CASE WHEN $2::varchar='PENDING' THEN NULL ELSE NOW() END WHERE id=$1", [instance.id, status]);
    await db.query('UPDATE delivery_requests SET status=$2,updated_at=NOW() WHERE id=$1', [requestId, status]);
    return {request_id: requestId, status};
  });
}

export async function schedule(pool, actor, requestId, body) {
  return transaction(pool, async db => {
    const request = (await db.query("SELECT *,to_char(requested_date,'YYYY-MM-DD') AS requested_date FROM delivery_requests WHERE id=$1 FOR UPDATE", [requestId])).rows[0];
    check(request, 404, 'Request not found');
    check(request.status === 'APPROVED', 409, 'Only approved requests can be scheduled');
    const input = scheduleInput(body, request);
    // Every scheduler locks the resource rows before checking overlaps.
    const vehicle = (await db.query('SELECT * FROM vehicles WHERE id=$1 FOR UPDATE', [input.vehicle])).rows[0];
    check(vehicle?.is_active, 422, 'Vehicle is unavailable');
    check(vehicle.max_load_kg != null && Number(vehicle.max_load_kg) >= Number(request.shipment_weight_kg), 422, 'Vehicle capacity is missing or insufficient');
    check(!request.requested_vehicle_type || request.requested_vehicle_type === vehicle.vehicle_type, 422, 'Vehicle type does not match request');
    if (input.driver) {
      const driver = (await db.query('SELECT * FROM app_users WHERE id=$1 FOR UPDATE', [input.driver])).rows[0];
      check(driver?.is_active && driver.role === 'DRIVER', 422, 'Active driver required');
    }
    const conflict = (await db.query(`SELECT id FROM delivery_schedules WHERE status<>'CANCELLED' AND
      (delivery_request_id=$1 OR ((vehicle_id=$2 OR ($3::bigint IS NOT NULL AND driver_id=$3)) AND scheduled_start<$5 AND scheduled_end>$4)) LIMIT 1`, [requestId, input.vehicle, input.driver, input.start, input.end])).rows[0];
    check(!conflict, 409, 'Request already scheduled or vehicle/driver has an overlapping schedule');
    return (await db.query(`INSERT INTO delivery_schedules(delivery_request_id,vehicle_id,driver_id,scheduled_start,scheduled_end,scheduled_by)
      VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`, [requestId, input.vehicle, input.driver, input.start, input.end, actor.id])).rows[0];
  });
}
