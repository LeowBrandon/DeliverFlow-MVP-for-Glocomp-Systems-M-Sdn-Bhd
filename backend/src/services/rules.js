import { check } from '../errors.js';

export const fields = {
  delivery_type: 'string', estimated_cost_rm: 'number', shipment_weight_kg: 'number',
  shipment_size: 'string', priority: 'string', urgency: 'string', delivery_zone: 'string',
  requested_vehicle_type: 'string', preferred_run: 'string', requested_date: 'string',
  customer_contact_name: 'string', customer_contact_phone: 'string',
  requirements: 'string', requester_role: 'string',destination_region:'string',destination_country:'string',transport_service_code:'string'
};
const ops = ['eq', 'ne', 'gt', 'gte', 'lt', 'lte', 'in', 'not_in', 'exists'];
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
export function validateConditions(conditions) {
  check(object(conditions), 400, 'conditions must be an object');
  for (const [key, value] of Object.entries(conditions)) {
    if (key === 'delivery_type') check(['NORMAL', 'PROJECT'].includes(value), 400, 'Invalid delivery type rule');
    else if (['cost_gte', 'cost_lt'].includes(key)) check(typeof value === 'number' && Number.isFinite(value) && value >= 0, 400, 'Invalid cost threshold');
    else if (['all', 'any'].includes(key)) {
      check(Array.isArray(value) && value.length > 0 && value.length <= 30, 400, 'Rule group needs 1-30 predicates');
      for (const rule of value) {
        check(object(rule) && Object.keys(rule).every(k => ['field', 'op', 'value'].includes(k)), 400, 'Invalid predicate');
        check(Object.hasOwn(fields, rule.field) && ops.includes(rule.op), 400, 'Unsupported rule field or operator');
        const validScalar = v => typeof v === fields[rule.field] && (typeof v !== 'number' || Number.isFinite(v));
        if (rule.op === 'exists') check(typeof rule.value === 'boolean', 400, 'exists requires a boolean');
        else if (['in', 'not_in'].includes(rule.op)) check(Array.isArray(rule.value) && rule.value.length > 0 && rule.value.length <= 100 && rule.value.every(validScalar), 400, 'Membership requires a typed nonempty list');
        else {
          check(validScalar(rule.value), 400, 'Invalid rule value type');
          if (['gt', 'gte', 'lt', 'lte'].includes(rule.op)) check(fields[rule.field] === 'number', 400, 'Ordered comparison requires a numeric field');
        }
      }
    } else check(false, 400, `Unsupported workflow condition: ${key}`);
  }
  return conditions;
}
function predicate(rule, request) {
  const raw = request[rule.field];
  const present = raw !== undefined && raw !== null && raw !== '';
  if (rule.op === 'exists') return present === rule.value;
  // Missing values never satisfy comparisons, including ne / not_in.
  if (!present) return false;
  const actual = fields[rule.field] === 'number' ? Number(raw) : raw;
  if (typeof actual === 'number' && !Number.isFinite(actual)) return false;
  switch (rule.op) {
    case 'eq': return actual === rule.value;
    case 'ne': return actual !== rule.value;
    case 'gt': return actual > rule.value;
    case 'gte': return actual >= rule.value;
    case 'lt': return actual < rule.value;
    case 'lte': return actual <= rule.value;
    case 'in': return rule.value.includes(actual);
    case 'not_in': return !rule.value.includes(actual);
  }
}
export function matchesConditions(conditions, request) {
  validateConditions(conditions);
  return Object.entries(conditions).every(([key, value]) => {
    if (key === 'all') return value.every(r => predicate(r, request));
    if (key === 'any') return value.some(r => predicate(r, request));
    if (key === 'delivery_type') return request.delivery_type === value;
    return predicate({field: 'estimated_cost_rm', op: key === 'cost_gte' ? 'gte' : 'lt', value}, request);
  });
}
export function validateActions(actions) {
  check(object(actions) && ['REJECT', 'REQUIRE'].includes(actions.type), 400, 'Policy action must be REJECT or REQUIRE');
  check(Object.keys(actions).every(k => ['type', 'message', 'fields'].includes(k)), 400, 'Unknown policy action property');
  check(typeof actions.message === 'string' && actions.message.trim().length > 0 && actions.message.length <= 500, 400, 'Policy needs a message (1-500 characters)');
  if (actions.type === 'REQUIRE') check(Array.isArray(actions.fields) && actions.fields.length > 0 && actions.fields.every(f => Object.hasOwn(fields, f)), 400, 'REQUIRE needs supported fields');
  return actions;
}
export function enforcePolicies(policies, request) {
  for (const rule of policies) {
    validateConditions(rule.conditions);
    validateActions(rule.actions);
    if (!matchesConditions(rule.conditions, request)) continue;
    const action = rule.actions;
    if (action.type === 'REJECT' || action.fields.some(f => request[f] === undefined || request[f] === null || request[f] === '')) {
      check(false, 422, action.message);
    }
  }
}
