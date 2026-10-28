import test from 'node:test';
import assert from 'node:assert/strict';
import {managementReport} from '../src/services/managementReport.js';
import {createConfiguredInsightService} from '../src/services/insightProvider.js';
import {createOllamaInsightService} from '../src/services/ollamaInsights.js';
import {selectionSchema,insightMessages} from '../src/services/managementInsights.js';

const row={total_requests:'10',eligible_requests:'8',completed_requests:'3',outstanding_requests:'5',pending_approval:'2',approved_unscheduled:'1',past_due_requests:'4',missing_estimates:'1',estimated_cost_rm:'2100.25',draft_requests:'1',rejected_requests:'1',cancelled_requests:'0'};
const report=await managementReport({query:async()=>({rows:[row]})},{from:'2026-10-01',to:'2026-10-31'});
const actor={id:'1',role:'MANAGEMENT'};
const env={AI_ENABLED:'true',AI_RUNTIME:'ollama',AI_BASE_URL:'http://127.0.0.1:11434/v1',AI_DEFAULT_MODEL:'qwen3-8b'};
const selection={observations:[{metric_id:'pending_approval',action_id:'review_approvals'}]};
function fixture({failure,gate,envPatch={},gpu=true}={}) {
  let resident=null;
  const calls=[];
  const fetchImpl=async(url,options={})=>{
    const body=options.body?JSON.parse(options.body):undefined;
    const path=new URL(url).pathname;calls.push({path,body,options});
    assert.equal(options.redirect,'error');
    const json=data=>new Response(JSON.stringify(data));
    if(path==='/api/ps')return json({models:resident?[{name:resident,size_vram:gpu?1000000:0}]:[]});
    if(path==='/api/tags')return json({models:['qwen3:4b','qwen3:8b','gemma4:12b','custom'].map(name=>({name}))});
    if(path==='/api/generate'){resident=null;return json({done:true});}
    if(path==='/api/chat'){
      if(gate)await gate;
      if(failure==='http')return new Response('private-provider-secret',{status:503});
      resident=body.model;
      return json({done:true,done_reason:'stop',message:{content:JSON.stringify(failure==='invalid'?{observations:[]}:selection)}});
    }
    assert.equal(path,'/v1/chat/completions');
    assert.equal(body.model,resident);
    return json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(selection)}}]});
  };
  return {calls,service:createConfiguredInsightService({env:{...env,...envPatch},fetchImpl})};
}

test('Ollama fully warms the selected model, then uses strict schema and the original validator',async()=>{
  const f=fixture();const result=await f.service.generate(report,actor,'qwen3-4b');
  assert.equal(result.source,'ai');assert.equal(result.model,'qwen3:4b');
  assert.equal(result.observations[0].fact,'Awaiting approval: 2.');
  assert.equal(result.preparation_attempted,true);
  assert.equal(result.prompt_version,'management-focus-v2-forms/schema-v1');
  const warm=f.calls.find(c=>c.path==='/api/chat'),actual=f.calls.find(c=>c.path==='/v1/chat/completions');
  assert.ok(f.calls.indexOf(warm)<f.calls.indexOf(actual));
  assert.deepEqual(warm.body.messages,insightMessages(report));
  assert.deepEqual(actual.body.messages,warm.body.messages);
  assert.deepEqual(actual.body.response_format.json_schema.schema,selectionSchema(report));
  assert.equal(warm.body.think,false);assert.equal(actual.body.reasoning_effort,'none');
  assert.equal(actual.body.max_tokens,512);assert.equal(actual.body.response_format.type,'json_schema');
  assert.equal(f.service.status().phase,'ready');
});
test('Ollama switching unloads the previous model and preserves each model identity',async()=>{
  const f=fixture();
  for(const id of ['qwen3-8b','gemma-4-12b','qwen3-4b'])assert.equal((await f.service.generate(report,actor,id)).source,'ai');
  assert.deepEqual(f.calls.filter(c=>c.path==='/api/generate').map(c=>c.body.model),['qwen3:8b','gemma4:12b']);
  assert.equal(f.calls.filter(c=>c.path==='/api/chat').length,3);
});
test('model loading shares the global capacity limit and releases it after completion',async()=>{
  let release;const gate=new Promise(r=>{release=r}),f=fixture({gate});
  const first=f.service.generate(report,actor,'qwen3-8b');
  await new Promise(r=>setTimeout(r,0));
  const busy=await f.service.generate(report,{id:'2',role:'ADMIN'},'qwen3-4b');
  assert.equal(busy.reason,'busy');assert.equal(busy.attempted,false);
  release();assert.equal((await first).source,'ai');
  assert.equal((await f.service.generate(report,actor,'qwen3-4b')).source,'ai');
});
test('preparation failure is labelled, does not leak provider text and never returns synthetic AI',async()=>{
  for(const failure of ['http','invalid']){
    const f=fixture({failure}),out=await f.service.generate(report,actor,'qwen3-8b');
    assert.equal(out.source,'rules');assert.equal(out.reason,'unavailable');
    assert.equal(out.preparation_failed,true);assert.equal(out.attempted,true);
    assert.ok(!JSON.stringify(out).includes('private-provider-secret'));
    assert.ok(!f.calls.some(c=>c.path==='/v1/chat/completions'));
  }
});
test('Colab preparation rejects CPU-only residency and skips disabled or invalid profiles',async()=>{
  assert.equal((await fixture({gpu:false}).service.generate(report,actor,'qwen3-8b')).preparation_failed,true);
  for(const patch of [{AI_ENABLED:'false'},{AI_QWEN3_8B_BASE_URL:'http://unapproved.example/v1'}]){
    const f=fixture({envPatch:patch}),out=await f.service.generate(report,actor,'qwen3-8b');
    assert.equal(out.attempted,false);assert.equal(f.calls.length,0);
  }
});
test('default model preparation works with cache reuse and custom aliases',async()=>{
  const f=fixture();await f.service.prepareDefault(report);
  const one=await f.service.generate(report,actor),two=await f.service.generate(report,actor);
  assert.equal(one.model_id,'qwen3-8b');assert.equal(two.cached,true);
  assert.equal(f.calls.filter(c=>c.path==='/api/chat').length,1);
  const custom=fixture({envPatch:{AI_MODEL:'custom',AI_DEFAULT_MODEL:undefined}});
  const output=await custom.service.generate(report,actor);
  assert.equal(output.model_label,'Existing configured model');assert.equal(output.model,'custom');
});
test('invalid model IDs and load limits fail before provider work',async()=>{
  const f=fixture();await assert.rejects(f.service.generate(report,actor,'qwen3:8b'),e=>e.status===400);
  assert.equal(f.calls.length,0);
  assert.throws(()=>createOllamaInsightService({env:{...env,AI_LOAD_TIMEOUT_MS:'0'}}),/AI_LOAD_TIMEOUT_MS/);
});
