import { randomUUID } from 'node:crypto';

export const PROMPT_VERSION = 'management-focus-v2-forms';
// Free-form factual prose cannot be verified reliably with a numeric regex.
// The model selects and orders evidence-backed topics. The server renders all
// figures and approved review suggestions from this catalogue.
const actions = {
  reviewed_scanned_forms:['review_forms','Review the confirmed form records; several forms can describe one delivery.'],
  scanned_forms_missing_amount:['check_form_amounts','Check whether missing amounts are expected for these form types; do not treat form amounts as actual spending.'],
  total_requests: ['review_volume', 'Review the request volume with the planning team.'],
  completed_requests: ['check_completion_records', 'Confirm the completion records with Logistics before using this figure for performance decisions.'],
  outstanding_requests: ['review_outstanding', 'Review the outstanding list and distinguish upcoming deliveries from those requiring follow-up.'],
  completion_rate: ['check_completion_records', 'Confirm the completion records with Logistics before using this figure for performance decisions.'],
  pending_approval: ['review_approvals', 'Ask the assigned approvers to review pending requests under the configured workflow.'],
  approved_unscheduled: ['review_scheduling', 'Ask Logistics to review approved requests that still need a schedule.'],
  past_due_requests: ['confirm_delivery_status', 'Confirm the actual delivery status with Logistics before treating these requests as delayed.'],
  estimated_cost_rm: ['review_estimates', 'Review known estimates alongside estimate coverage. Actual spending is not available.'],
  missing_estimates: ['complete_estimates', 'Ask the responsible team to review missing cost estimates.'],
};
const positiveOnly = new Set(['outstanding_requests', 'pending_approval', 'approved_unscheduled', 'past_due_requests', 'missing_estimates','reviewed_scanned_forms','scanned_forms_missing_amount']);
const messageFor = {
  standard: 'Standard summary based on recorded figures. Generate an AI-assisted draft to select review topics.',
  disabled: 'AI is not enabled. The standard summary remains available.',
  unconfigured: 'The AI service is not configured correctly. The standard summary remains available.',
  empty: 'No eligible deliveries are recorded for this period.',
  busy: 'The AI service is busy. The standard summary remains available.',
  rate_limited: 'Please wait briefly before generating another draft. The standard summary remains available.',
  unavailable: 'The AI service could not produce a valid draft. The standard summary remains available.',
  audit_unavailable: 'The AI audit record could not be saved. The standard summary remains available.',
  cold_model: 'This model is not loaded. The standard summary is ready; load models only in the evaluation workspace.',
  deadline_exceeded: 'AI exceeded its response-time budget. Use the available standard summary and review the timing before selecting this model.',
};

export function candidates(report) {
  return report.metrics.filter(m => actions[m.id] && m.value !== null && (!positiveOnly.has(m.id) || m.value > 0))
    .map(m => ({ ...m, action_id: actions[m.id][0], suggested_action: actions[m.id][1] }));
}
export function selectionSchema(report) {
  return {type:'object',properties:{observations:{type:'array',minItems:1,maxItems:3,items:{anyOf:candidates(report).map(metric=>({
    type:'object',properties:{metric_id:{type:'string',enum:[metric.id]},action_id:{type:'string',enum:[metric.action_id]}},
    required:['metric_id','action_id'],additionalProperties:false,
  }))}}},required:['observations'],additionalProperties:false};
}
export function insightMessages(report) {
  return [
    {role:'system',content:'You select management review topics from verified delivery report data. Choose and order 1 to 3 useful topics from the supplied candidates. Return only JSON: {"observations":[{"metric_id":"...","action_id":"..."}]}. Copy IDs exactly from the same candidate. Do not include prose, numbers, tools or extra keys. Do not infer causes or operational decisions. All suggestions require human review.'},
    {role:'user',content:JSON.stringify({period:report.period,as_of_date:report.as_of_date,limitations:report.limitations,candidates:candidates(report)})},
  ];
}
function renderObservation(metric) {
  const value = metric.unit === 'RM' ? `RM ${metric.value}` : `${metric.value}${metric.unit === '%' ? '%' : ''}`;
  return { metric_id: metric.id, fact: `${metric.label}: ${value}.`, action_id: metric.action_id, suggested_action: metric.suggested_action };
}
export function standardSummary(report, reason = 'disabled') {
  const priority = ['past_due_requests', 'pending_approval', 'approved_unscheduled', 'missing_estimates', 'scanned_forms_missing_amount', 'reviewed_scanned_forms', 'outstanding_requests', 'completion_rate', 'total_requests'];
  const available = candidates(report);
  const observations = priority.map(id => available.find(m => m.id === id)).filter(Boolean).slice(0, 3).map(renderObservation);
  return { source: 'rules', advisory_only: true, reason, message: messageFor[reason],
    summary: observations.map(o => o.fact).join(' '), observations, prompt_version: PROMPT_VERSION };
}
export function validateSelection(content, report) {
  const parsed = JSON.parse(content);
  if (!parsed || Array.isArray(parsed) || Object.keys(parsed).join() !== 'observations' || !Array.isArray(parsed.observations) || parsed.observations.length < 1 || parsed.observations.length > 3) throw new Error('Invalid selection');
  const available = candidates(report), seen = new Set();
  return parsed.observations.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).sort().join() !== 'action_id,metric_id') throw new Error('Invalid observation');
    const metric = available.find(m => m.id === item.metric_id && m.action_id === item.action_id);
    if (!metric || seen.has(metric.id)) throw new Error('Unsupported or duplicate evidence');
    seen.add(metric.id);
    return renderObservation(metric);
  });
}

export function aiConfig(env = process.env) {
  if (env.AI_ENABLED !== 'true') return { enabled: false };
  try {
    const base = new URL(env.AI_BASE_URL);
    const allowed = (env.AI_ALLOWED_HOSTS || '127.0.0.1,localhost,[::1]').split(',').map(s => s.trim());
    const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname);
    if (!allowed.includes(base.hostname) || base.username || base.password || base.search || base.hash ||
      !(base.protocol === 'https:' || (base.protocol === 'http:' && loopback))) throw new Error('Invalid endpoint');
    const model = env.AI_MODEL?.trim();
    if (!model || model.length > 200 || /[\r\n]/.test(model)) throw new Error('Invalid model');
    const reasoningEffort = env.AI_REASONING_EFFORT?.trim();
    if (reasoningEffort && !['none', 'minimal', 'low', 'medium', 'high'].includes(reasoningEffort)) throw new Error('Invalid reasoning option');
    if (env.AI_RESPONSE_FORMAT && !['json_object','json_schema'].includes(env.AI_RESPONSE_FORMAT)) throw new Error('Invalid response format');
    const integer = (name, fallback, min, max) => {
      const n = env[name] === undefined ? fallback : Number(env[name]);
      if (!Number.isInteger(n) || n < min || n > max) throw new Error('Invalid limit');
      return n;
    };
    return { enabled: true, endpoint: base.href.replace(/\/$/, '') + '/chat/completions', model,
      key: env.AI_API_KEY || '', structured: env.AI_RESPONSE_FORMAT === 'json_schema', timeout: integer('AI_TIMEOUT_MS', 15000, 100, 30000),
      concurrency: integer('AI_MAX_CONCURRENCY', 1, 1, 4), cacheMs: integer('AI_CACHE_TTL_SECONDS', 300, 0, 900) * 1000, ...(reasoningEffort ? {reasoningEffort} : {}) };
  } catch { return { enabled: true, invalid: true }; }
}

async function readBounded(response) {
  if (!response.ok || !response.body) { await response.body?.cancel(); throw new Error('Inference failed'); }
  const reader = response.body.getReader();
  let size = 0; const chunks = [];
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 65536) throw new Error('Response too large');
      chunks.push(Buffer.from(value));
    }
  } finally { await reader.cancel(); }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export function createInsightService({ config = aiConfig(), fetchImpl = fetch, clock = Date.now, limiter = {active: 0} } = {}) {
  const cache = new Map(), inFlight = new Map(), rate = new Map();
  async function generate(report, actor, {refresh = false} = {}) {
    const fallback = reason => ({...standardSummary(report, reason), attempted: false, cached: false});
    if (!config.enabled) return fallback('disabled');
    if (config.invalid) return fallback('unconfigured');
    if (!report.metrics.some(m=>['eligible_requests','reviewed_scanned_forms'].includes(m.id)&&m.value>0)) return fallback('empty');
    const key = `${actor.id}:${actor.role}:${report.snapshot_id}`;
    const hit = cache.get(key);
    if (!refresh && hit && hit.expires > clock()) return { ...hit.value, cached: true, attempted: false };
    cache.delete(key);
    if (inFlight.has(key)) {
      if (refresh) return fallback('busy');
      const shared = await inFlight.get(key);
      return {...shared, cached: shared.source === 'ai', attempted: false};
    }
    const last = rate.get(String(actor.id));
    if (last !== undefined && clock() - last < 10000) return fallback('rate_limited');
    if (limiter.active >= config.concurrency) return fallback('busy');
    rate.set(String(actor.id), clock());
    if (rate.size > 256) rate.delete(rate.keys().next().value);
    const job = (async () => {
      limiter.active++;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), config.timeout);
      try {
        const response = await fetchImpl(config.endpoint, {
          method: 'POST', redirect: 'error', signal: controller.signal,
          headers: { 'Content-Type': 'application/json', ...(config.key ? { Authorization: `Bearer ${config.key}` } : {}) },
          body: JSON.stringify({ model: config.model, temperature: 0, max_tokens: 512, stream: false,
            ...(config.reasoningEffort ? {reasoning_effort: config.reasoningEffort} : {}),
            response_format: config.structured ? {type:'json_schema',json_schema:{name:'deliverflow_selection',strict:true,schema:selectionSchema(report)}} : {type:'json_object'},
            messages: insightMessages(report) }),
        });
        const data = await readBounded(response);
        if (data.choices?.length !== 1 || data.choices[0].finish_reason !== 'stop' || data.choices[0].message?.tool_calls) throw new Error('Incomplete response');
        const observations = validateSelection(data.choices[0].message.content, report);
        const result = { source: 'ai', advisory_only: true, reason: null, message: 'AI selected these review topics. Figures and wording come from verified report data. Review before acting.',
          summary: observations.map(o => o.fact).join(' '), observations, model: config.model,
          prompt_version: config.structured ? PROMPT_VERSION+'/schema-v1' : PROMPT_VERSION, cached: false, attempted: true,
          usage: Object.fromEntries(Object.entries(data.usage??{}).filter(([key,value])=>['prompt_tokens','completion_tokens','total_tokens'].includes(key)&&Number.isInteger(value)&&value>=0)) };
        cache.set(key, { value: result, expires: clock() + config.cacheMs });
        if (cache.size > 128) cache.delete(cache.keys().next().value);
        return result;
      } catch { return {...fallback('unavailable'), attempted: true}; }
      finally { clearTimeout(timer); limiter.active--; }
    })();
    inFlight.set(key, job);
    try { return await job; } finally { inFlight.delete(key); }
  }
  return { generate };
}

export async function auditedInsight(db, service, report, actor, modelId, options) {
  const started = Date.now(), runId = randomUUID();
  const insight = await service.generate(report, actor, modelId, options);
  try {
    await db.query(`INSERT INTO ai_insight_runs
      (id,actor_id,period_from,period_to,snapshot_id,prompt_version,model,source,fallback_reason,cached,latency_ms,evidence_ids,model_revision,evaluation_only,attempted)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15)`,
    [runId, actor.id, report.period.from, report.period.to, report.snapshot_id, insight.prompt_version ?? PROMPT_VERSION, insight.model ?? null,
      insight.source, insight.reason, insight.cached ?? false, Date.now() - started, JSON.stringify(insight.observations.map(o => o.metric_id)),insight.model_revision??null,options?.evaluation===true,insight.attempted??null]);
    return { ...insight, evaluation_only:options?.evaluation===true, run_id: runId };
  } catch {
    console.error('AI audit write failed');
    const {model_id, model_label, model, elapsed_ms, attempted, cached} = insight;
    return {...standardSummary(report, 'audit_unavailable'), model_id, model_label, model, elapsed_ms, attempted, cached};
  }
}
