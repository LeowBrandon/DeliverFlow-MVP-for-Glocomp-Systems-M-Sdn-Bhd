import test from 'node:test';
import assert from 'node:assert/strict';
import { reportPeriod, managementReport } from '../src/services/managementReport.js';
import { aiConfig, candidates, validateSelection, createInsightService, auditedInsight } from '../src/services/managementInsights.js';

const row = { total_requests: '10', eligible_requests: '8', completed_requests: '3', outstanding_requests: '5', pending_approval: '2', approved_unscheduled: '1', past_due_requests: '4', missing_estimates: '1', estimated_cost_rm: '2100.25', draft_requests: '1', rejected_requests: '1', cancelled_requests: '0' };
const db = { query: async () => ({ rows: [row] }) };
const report = await managementReport(db, { from: '2026-10-01', to: '2026-10-31' }, new Date('2026-10-18T16:00:00Z'));
const actor = { id: '1', role: 'MANAGEMENT' };
const config = aiConfig({ AI_ENABLED: 'true', AI_BASE_URL: 'http://127.0.0.1:11434/v1', AI_MODEL: 'test-only-model' });
const selection = { observations: [{ metric_id: 'past_due_requests', action_id: 'confirm_delivery_status' }] };
const reply = content => new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(content) } }] }));

test('report periods reject malformed, reversed, extra and oversized input', () => {
  assert.deepEqual(reportPeriod({ from: '2024-02-29', to: '2024-02-29' }), { from: '2024-02-29', to: '2024-02-29' });
  for (const p of [{ from: '2026-02-29', to: '2026-03-01' }, { from: '2026-10-02', to: '2026-10-01' }, { from: '2025-01-01', to: '2026-12-01' }, { from: '2026-10-01', to: '2026-10-31', role: 'ADMIN' }, { from: ['2026-10-01'], to: '2026-10-31' }]) assert.throws(() => reportPeriod(p));
});
test('report uses Malaysia day and stable snapshot IDs with exact money strings', async () => {
  assert.equal(report.as_of_date, '2026-10-19');
  assert.equal(report.metrics.find(m => m.id === 'completion_rate').value, 37.5);
  assert.equal(report.metrics.find(m => m.id === 'estimated_cost_rm').value, '2100.25');
  const later = await managementReport(db, report.period, new Date('2026-10-18T17:00:00Z'));
  assert.equal(report.snapshot_id, later.snapshot_id);
  const changed = await managementReport({ query: async () => ({ rows: [{ ...row, pending_approval: '3' }] }) }, report.period, new Date(report.generated_at));
  assert.notEqual(changed.snapshot_id, report.snapshot_id);
});
test('no denominator and missing estimates stay unavailable', async () => {
  const empty = Object.fromEntries(Object.keys(row).map(k => [k, k === 'estimated_cost_rm' ? null : '0']));
  const r = await managementReport({ query: async () => ({ rows: [empty] }) }, report.period);
  assert.equal(r.metrics.find(m => m.id === 'completion_rate').value, null);
  assert.equal(r.metrics.find(m => m.id === 'estimated_cost_rm').value, null);
  assert.equal((await createInsightService({ config, fetchImpl: () => assert.fail('must not call') }).generate(r, actor)).reason, 'empty');
});
test('selection rejects invented metrics, extra claims, duplicate topics and mismatched actions', () => {
  assert.equal(validateSelection(JSON.stringify(selection), report)[0].fact, 'Past requested date: 4.');
  const invalid = [null, [], {}, { observations: [] }, { ...selection, summary: 'Invented cost 900' },
    { observations: [{ metric_id: 'outsourcing', action_id: 'review_volume' }] },
    { observations: [{ metric_id: 'past_due_requests', action_id: 'review_volume' }] },
    { observations: [{ ...selection.observations[0], value: 99 }] },
    { observations: [selection.observations[0], selection.observations[0]] },
    { observations: [{ metric_id: 'cancelled_requests', action_id: 'delete_records' }] }];
  for (const item of invalid) assert.throws(() => validateSelection(JSON.stringify(item), report));
  assert.throws(() => validateSelection('```json\n{}\n```', report));
  assert.ok(candidates(report).every(m => m.action_id));
});
test('endpoint configuration fails closed and supports explicit internal HTTPS allowlist', () => {
  assert.equal(aiConfig({}).enabled, false);
  const env = { AI_ENABLED: 'true', AI_MODEL: 'test-only-model' };
  for (const url of ['http://remote.internal/v1', 'https://public.example/v1', 'http://user:pass@localhost/v1', 'http://localhost/v1?x=1']) assert.ok(aiConfig({ ...env, AI_BASE_URL: url }).invalid);
  assert.equal(aiConfig({ ...env, AI_BASE_URL: 'https://llm.internal/v1', AI_ALLOWED_HOSTS: 'llm.internal' }).invalid, undefined);
  assert.ok(aiConfig({ ...env, AI_BASE_URL: 'http://localhost/v1', AI_MAX_CONCURRENCY: '99' }).invalid);
});
test('only aggregate candidates go to the model; responses render trusted values', async () => {
  let sent;
  const service = createInsightService({ config, fetchImpl: async (url, options) => { sent = { url, options }; return reply(selection); } });
  const output = await service.generate(report, actor);
  assert.equal(output.source, 'ai');
  assert.equal(output.advisory_only, true);
  assert.equal(output.observations[0].fact, 'Past requested date: 4.');
  const payload = JSON.parse(sent.options.body);
  assert.equal(sent.options.redirect, 'error');
  assert.equal(payload.tools, undefined);
  const input = JSON.parse(payload.messages[1].content);
  assert.deepEqual(Object.keys(input).sort(), ['as_of_date', 'candidates', 'limitations', 'period']);
  assert.ok(!sent.options.body.includes('customer_name'));
});
test('disabled, invalid JSON, refusal, HTTP errors and oversized responses retain rule summary', async () => {
  assert.equal((await createInsightService({ config: { enabled: false } }).generate(report, actor)).reason, 'disabled');
  assert.equal((await createInsightService({ config: { enabled: true, invalid: true } }).generate(report, actor)).reason, 'unconfigured');
  const responses = [() => new Response('bad'), () => new Response('unavailable', { status: 503 }), () => reply({ observations: [] }), () => new Response('x'.repeat(65537)),
    () => new Response(JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: JSON.stringify(selection) } }] })),
    () => { throw new Error('private-host-secret'); }];
  for (const response of responses) {
    const r = await createInsightService({ config, fetchImpl: async () => response() }).generate(report, actor);
    assert.equal(r.reason, 'unavailable'); assert.equal(r.source, 'rules'); assert.ok(!JSON.stringify(r).includes('secret'));
  }
});
test('timeout aborts stalled inference and releases capacity', async () => {
  const service = createInsightService({ config: { ...config, timeout: 15 }, fetchImpl: async (_, { signal }) =>
    new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })) });
  assert.equal((await service.generate(report, actor)).reason, 'unavailable');
  assert.equal((await service.generate(report, { ...actor, id: '2' })).reason, 'unavailable');
});
test('cache is bounded by actor and snapshot; TTL, rate limits, deduplication and busy fallback work', async () => {
  let now = 0, calls = 0, release;
  const service = createInsightService({ config, clock: () => now, fetchImpl: async () => {
    calls++; await new Promise(resolve => { release = resolve; }); return reply(selection);
  } });
  const first = service.generate(report, actor), duplicate = service.generate(report, actor);
  assert.equal((await service.generate(report, { ...actor, id: '2' })).reason, 'busy');
  release(); assert.equal((await first).source, 'ai'); assert.equal((await duplicate).cached, true);
  assert.equal(calls, 1);
  assert.equal((await service.generate(report, actor)).cached, true);
  assert.equal((await service.generate({ ...report, snapshot_id: 'new' }, actor)).reason, 'rate_limited');
  now = 300001;
  const expired = service.generate(report, actor); release(); await expired;
  assert.equal(calls, 2);
  const other = service.generate(report, { ...actor, id: '2' }); release(); await other;
  assert.equal(calls, 3);
});
test('audit failure returns standard report, and metadata excludes raw content', async () => {
  const service = { generate: async () => ({ source: 'ai', observations: [{ metric_id: 'past_due_requests' }], reason: null, model: 'test' }) };
  let params;
  const ok = await auditedInsight({ query: async (_, p) => { params = p; } }, service, report, actor);
  assert.match(ok.run_id, /^[a-f0-9-]{36}$/);
  assert.equal(params[11], '["past_due_requests"]');
  const failed = await auditedInsight({ query: async () => { throw new Error('storage unavailable'); } }, service, report, actor);
  assert.equal(failed.source, 'rules'); assert.equal(failed.reason, 'audit_unavailable');
});
