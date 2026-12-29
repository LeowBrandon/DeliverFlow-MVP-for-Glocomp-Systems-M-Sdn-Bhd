import { check } from '../errors.js';
import { authorizeActor } from '../auth.js';
import { bodyObject, number, text } from '../validation.js';
import { validateConditions, validateActions } from './rules.js';
import { transaction, CONFIG_LOCK } from './deliveries.js';

export function configInput(kind, body) {
  const policy = kind === 'policies';
  bodyObject(body, [policy ? 'rule_name' : 'name', 'description', 'conditions', 'priority', 'is_active', policy ? 'actions' : 'steps']);
  const result = {
    [policy ? 'rule_name' : 'name']: text(body[policy ? 'rule_name' : 'name'], 'name', 150),
    description: text(body.description, 'description', 2000, false),
    conditions: validateConditions(body.conditions),
    priority: number(body.priority, 'priority', 0, 2147483647, 0),
    is_active: body.is_active
  };
  check(typeof body.is_active === 'boolean', 400, 'is_active must be boolean');
  if (policy) result.actions = validateActions(body.actions);
  else {
    check(Array.isArray(body.steps) && body.steps.length > 0 && body.steps.length <= 30, 400, 'Workflow needs 1-30 steps');
    const keys = new Set();
    result.steps = body.steps.map(s => {
      bodyObject(s, ['step_order', 'approver_role', 'is_required']);
      number(s.step_order, 'step_order', 1, 100, 0);
      check(['LOGISTICS', 'MANAGEMENT', 'ADMIN'].includes(s.approver_role) && typeof s.is_required === 'boolean', 400, 'Invalid step role or required flag');
      const key = `${s.step_order}:${s.approver_role}`;
      check(!keys.has(key), 400, 'Duplicate step'); keys.add(key);
      return s;
    });
    check(result.steps.some(s => s.is_required), 400, 'At least one required step is necessary');
  }
  return result;
}

export async function audit(db, actor, type, entityId, before, after) {
  await db.query(`INSERT INTO configuration_audit_records(actor_id,entity_type,entity_id,before_value,after_value)
    VALUES ($1,$2,$3,$4,$5)`, [actor.id, type, entityId, before == null ? null : JSON.stringify(before), JSON.stringify(after)]);
}

export async function saveConfiguration(pool, actor, kind, entityId, body) {
  const input = configInput(kind, body);
  const table = kind === 'policies' ? 'business_policy_rules' : 'approval_workflows';
  return transaction(pool, async db => {
    await db.query('SELECT pg_advisory_xact_lock($1)', [CONFIG_LOCK]);
    await authorizeActor(db, actor, ['MANAGEMENT', 'ADMIN'], 'Management/Admin required');
    let before = null;
    if (entityId) {
      before = (await db.query(`SELECT * FROM ${table} WHERE id=$1 FOR UPDATE`, [entityId])).rows[0];
      check(before, 404, 'Configuration not found');
      if (kind === 'workflows') before.steps = (await db.query('SELECT * FROM approval_workflow_steps WHERE workflow_id=$1 AND retired=FALSE ORDER BY step_order,id', [entityId])).rows;
    }
    const {steps, ...valuesObject} = input;
    const columns = Object.keys(valuesObject);
    const values = Object.values(valuesObject).map(v => typeof v === 'object' && v !== null ? JSON.stringify(v) : v);
    const saved = entityId
      ? (await db.query(`UPDATE ${table} SET ${columns.map((c, i) => `${c}=$${i + 1}`).join(',')},updated_at=NOW() WHERE id=$${values.length + 1} RETURNING *`, [...values, entityId])).rows[0]
      : (await db.query(`INSERT INTO ${table}(${columns.join(',')}) VALUES (${values.map((_, i) => `$${i + 1}`).join(',')}) RETURNING *`, values)).rows[0];
    if (steps) {
      // Retain source rows for legacy audit foreign keys; instances use independent snapshots.
      await db.query('UPDATE approval_workflow_steps SET retired=TRUE WHERE workflow_id=$1', [saved.id]);
      for (const s of steps) await db.query(`INSERT INTO approval_workflow_steps(workflow_id,step_order,approver_role,is_required)
        VALUES ($1,$2,$3,$4) ON CONFLICT(workflow_id,step_order,approver_role)
        DO UPDATE SET is_required=EXCLUDED.is_required,retired=FALSE`, [saved.id, s.step_order, s.approver_role, s.is_required]);
      saved.steps = steps;
    }
    await audit(db, actor, kind, saved.id, before, saved);
    return saved;
  });
}

export async function savePricing(pool, actor, type, body) {
  check(['NORMAL', 'PROJECT'].includes(type), 400, 'Invalid delivery type');
  bodyObject(body, ['base_cost_rm', 'per_kg_rm']);
  number(body.base_cost_rm, 'base_cost_rm', 0, 9999999999.99);
  number(body.per_kg_rm, 'per_kg_rm', 0, 9999999999.99);
  return transaction(pool, async db => {
    await db.query('SELECT pg_advisory_xact_lock($1)', [CONFIG_LOCK]);
    await authorizeActor(db, actor, ['MANAGEMENT', 'ADMIN'], 'Management/Admin required');
    const before = (await db.query('SELECT * FROM delivery_pricing WHERE delivery_type=$1', [type])).rows[0];
    const saved = (await db.query(`INSERT INTO delivery_pricing(delivery_type,base_cost_rm,per_kg_rm,updated_by)
      VALUES ($1,$2,$3,$4) ON CONFLICT(delivery_type) DO UPDATE SET base_cost_rm=EXCLUDED.base_cost_rm,
      per_kg_rm=EXCLUDED.per_kg_rm,updated_by=EXCLUDED.updated_by,updated_at=NOW() RETURNING *`, [type, body.base_cost_rm, body.per_kg_rm, actor.id])).rows[0];
    await audit(db, actor, 'pricing', type, before, saved);
    return saved;
  });
}
