
import pool from '../config/db.js';
import { matchesConditions as evaluateConditions, validateConditions } from './rules.js';

// Check whether a delivery matches a workflow rule
function matchesConditions(conditions, request) {
  if (!conditions || typeof conditions !== 'object' ||
      Array.isArray(conditions) ||
      Object.keys(conditions).length === 0) {
    throw new Error('Invalid workflow conditions');
  }

  for (const [key, expected] of Object.entries(conditions)) {
    switch (key) {
      case 'delivery_type':
        if (!['NORMAL', 'PROJECT'].includes(expected)) {
          throw new Error('Invalid delivery type rule');
        }

        if (request.delivery_type !== expected) {
          return false;
        }
        break;

      case 'cost_gte':
      case 'cost_lt': {
        if (typeof expected !== 'number' ||
            !Number.isFinite(expected) || expected < 0) {
          throw new Error('Invalid cost threshold');
        }

        const rawCost = request.estimated_cost_rm;

        if (rawCost === null || rawCost === undefined ||
            rawCost === '') {
          return false;
        }

        const cost = Number(rawCost);

        if (!Number.isFinite(cost) || cost < 0) {
          return false;
        }

        if (key === 'cost_gte' && cost < expected) {
          return false;
        }

        if (key === 'cost_lt' && cost >= expected) {
          return false;
        }
        break;
      }

      default:
        // Unsupported rules must never be silently ignored
        throw new Error(`Unsupported workflow condition: ${key}`);
    }
  }

  return true;
}

// Select the matching workflow from PostgreSQL
export async function selectApprovalWorkflow(request, db = pool) {
  if (!['NORMAL', 'PROJECT'].includes(request.delivery_type)) {
    throw new Error('Invalid delivery type');
  }

  const result = await db.query(`
    SELECT id, name, conditions, priority
    FROM approval_workflows
    WHERE is_active = TRUE
    ORDER BY priority ASC, id ASC
    FOR SHARE
  `);

  // Validate every active workflow configuration
  for (const workflow of result.rows) {
    validateConditions(workflow.conditions);
  }

  const matches = result.rows.filter(workflow => {
    // Preserve the original matcher for existing demo rule shapes; extend with
    // the typed predicate engine for new groups and explicit catch-all rules.
    const keys = Object.keys(workflow.conditions);
    const legacy = keys.length > 0 && keys.every(key => ['delivery_type', 'cost_gte', 'cost_lt'].includes(key));
    return legacy ? matchesConditions(workflow.conditions, request) : evaluateConditions(workflow.conditions, request);
  });

  if (matches.length === 0) {
    throw new Error('No matching approval workflow');
  }

  // Lower number = higher priority
  const selected = matches[0];

  // Reject equal-priority conflicts
  if (matches.some(workflow =>
    workflow.id !== selected.id &&
    workflow.priority === selected.priority
  )) {
    throw new Error('Conflicting approval workflows');
  }

  const stepsResult = await db.query(`
    SELECT step_order, approver_role, is_required
    FROM approval_workflow_steps
    WHERE workflow_id = $1 AND retired = FALSE
    ORDER BY step_order ASC
  `, [selected.id]);

  if (stepsResult.rows.length === 0) {
    throw new Error('Workflow has no approval steps');
  }

  return {
    workflow_id: selected.id,
    workflow_name: selected.name,
    conditions: selected.conditions,
    steps: stepsResult.rows
  };
}
