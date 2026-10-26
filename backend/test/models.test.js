import test from 'node:test';
import assert from 'node:assert/strict';
import { createModelInsightService, INSIGHT_MODELS } from '../src/services/insightModels.js';
import { auditedInsight } from '../src/services/managementInsights.js';
import { managementReport } from '../src/services/managementReport.js';

const row = {total_requests:'10',eligible_requests:'8',completed_requests:'3',outstanding_requests:'5',pending_approval:'2',approved_unscheduled:'1',past_due_requests:'4',missing_estimates:'1',estimated_cost_rm:'2100.25',draft_requests:'1',rejected_requests:'1',cancelled_requests:'0'};
const report = await managementReport({query:async()=>({rows:[row]})}, {from:'2026-10-01',to:'2026-10-31'}, new Date('2026-10-23T00:00:00Z'));
const actor={id:'1',role:'MANAGEMENT'};
const env={AI_ENABLED:'true',AI_BASE_URL:'http://127.0.0.1:11434/v1',AI_REASONING_EFFORT:'none'};
const selection={observations:[{metric_id:'pending_approval',action_id:'review_approvals'}]};
const response=()=>new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify(selection)}}]}));

test('catalog lists all three profiles without disclosing provider URLs or credentials',()=>{
  const service=createModelInsightService({env:{...env,AI_API_KEY:'private-service-key'}});
  const catalog=service.catalog();
  assert.deepEqual(catalog.models.map(m=>m.id),['gemma-4-12b','qwen3-4b','qwen3-8b']);
  assert.equal(catalog.default_model_id,'qwen3-8b');
  assert.ok(!JSON.stringify(catalog).includes('private-service-key'));
  assert.ok(!JSON.stringify(catalog).includes('127.0.0.1'));
  assert.ok(catalog.models.every(m=>m.status==='configured'));
  const off=createModelInsightService({env:{}});
  assert.ok(off.catalog().models.every(m=>m.status==='disabled'));
});

test('all three aliases route independently with identical report prompts',async()=>{
  const calls=[];
  const service=createModelInsightService({env,fetchImpl:async(url,opts)=>{calls.push({url,headers:opts.headers,body:JSON.parse(opts.body)});return response();}});
  for(const profile of INSIGHT_MODELS){
    const result=await service.generate(report,actor,profile.id);
    assert.equal(result.model,profile.tag);assert.equal(result.model_id,profile.id);
    assert.equal(result.model_label,profile.label);assert.equal(result.source,'ai');
    assert.equal(result.attempted,true);assert.ok(result.elapsed_ms>=0);
  }
  assert.deepEqual(calls.map(c=>c.body.model),['gemma4:12b','qwen3:4b','qwen3:8b']);
  assert.ok(calls.every(c=>c.body.reasoning_effort==='none'));
  assert.ok(calls.every(c=>JSON.stringify(c.body.messages)===JSON.stringify(calls[0].body.messages)));
});

test('model ID allowlist rejects client URLs, arrays and arbitrary names',async()=>{
  const service=createModelInsightService({env,fetchImpl:()=>assert.fail('no request expected')});
  for(const id of ['qwen3:4b','https://evil.example/v1',null,{},['qwen3-4b'],'__proto__']){
    await assert.rejects(service.generate(report,actor,id),e=>e.status===400);
  }
  assert.throws(()=>createModelInsightService({env:{...env,AI_DEFAULT_MODEL:'wrong'}}),/AI_DEFAULT_MODEL/);
});

test('separate endpoints, keys and per-model thinking options do not leak between providers',async()=>{
  const requests=[];
  const service=createModelInsightService({env:{...env,AI_ALLOWED_HOSTS:'127.0.0.1,gemma.internal',
    AI_GEMMA4_12B_BASE_URL:'https://gemma.internal/v1',AI_GEMMA4_12B_API_KEY:'gemma-secret',
    AI_GEMMA4_12B_MODEL:'approved-gemma-alias',AI_QWEN3_4B_REASONING_EFFORT:''},
    fetchImpl:async(url,options)=>{requests.push({url,options,body:JSON.parse(options.body)});return response();}});
  await service.generate(report,actor,'gemma-4-12b');
  await service.generate(report,actor,'qwen3-4b');
  assert.equal(requests[0].url,'https://gemma.internal/v1/chat/completions');
  assert.equal(requests[0].options.headers.Authorization,'Bearer gemma-secret');
  assert.equal(requests[0].body.model,'approved-gemma-alias');
  assert.equal(requests[1].options.headers.Authorization,undefined);
  assert.equal(requests[1].body.reasoning_effort,undefined);
});

test('global concurrency limit applies across models and releases after failure',async()=>{
  let release,calls=0;
  const service=createModelInsightService({env,fetchImpl:async()=>{calls++;await new Promise(r=>{release=r});return new Response('down',{status:503});}});
  const first=service.generate(report,actor,'gemma-4-12b');
  const busy=await service.generate(report,{id:'2',role:'ADMIN'},'qwen3-4b');
  assert.equal(busy.reason,'busy');assert.equal(busy.model_label,'Qwen3 4B');assert.equal(busy.attempted,false);
  release();assert.equal((await first).reason,'unavailable');
  const next=service.generate(report,actor,'qwen3-8b');release();await next;
  assert.equal(calls,2);
});

test('caches are isolated by model and fresh comparison bypasses them without bypassing throttle',async()=>{
  let now=100000,calls=0;
  const service=createModelInsightService({env,clock:()=>now,fetchImpl:async()=>{calls++;return response();}});
  for(const p of INSIGHT_MODELS) await service.generate(report,actor,p.id);
  assert.equal(calls,3);
  const cached=await service.generate(report,actor,'gemma-4-12b');
  assert.equal(cached.cached,true);assert.equal(cached.attempted,false);
  const throttled=await service.generate(report,actor,'gemma-4-12b',{refresh:true});
  assert.equal(throttled.reason,'rate_limited');
  now+=11000;
  for(const p of INSIGHT_MODELS) assert.equal((await service.generate(report,actor,p.id,{refresh:true})).cached,false);
  assert.equal(calls,6);
});

test('one invalid model configuration does not disable the other profiles',async()=>{
  let calls=0;
  const service=createModelInsightService({env:{...env,AI_GEMMA4_12B_BASE_URL:'http://not-allowed/v1'},
    fetchImpl:async()=>{calls++;return response();}});
  assert.equal((await service.generate(report,actor,'gemma-4-12b')).reason,'unconfigured');
  assert.equal((await service.generate(report,actor,'qwen3-4b')).source,'ai');
  assert.equal((await service.generate(report,actor,'qwen3-8b')).source,'ai');
  assert.equal(calls,2);
});

test('legacy custom alias stays usable without falsely labelling it Gemma',async()=>{
  const service=createModelInsightService({env:{...env,AI_MODEL:'existing-private-model'},fetchImpl:async()=>response()});
  assert.equal(service.catalog().default_model_id,'configured-model');
  assert.equal((await service.generate(report,actor)).model_label,'Existing configured model');
  assert.equal(service.comparisonModelIds().length,3);
});

test('audit retains attempted model on provider failure and preserves model identity if audit fails',async()=>{
  const service=createModelInsightService({env,fetchImpl:async()=>new Response('down',{status:503})});
  let values;
  const result=await auditedInsight({query:async(_,params)=>{values=params;}},service,report,actor,'qwen3-8b');
  assert.equal(result.source,'rules');assert.equal(result.model,'qwen3:8b');assert.equal(values[6],'qwen3:8b');
  const failure=await auditedInsight({query:async()=>{throw new Error('down');}},service,report,actor,'gemma-4-12b');
  assert.equal(failure.reason,'audit_unavailable');assert.equal(failure.model_label,'Gemma 4 12B');
  assert.equal(failure.run_id,undefined);
});
