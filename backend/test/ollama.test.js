import test from 'node:test';
import assert from 'node:assert/strict';
import {managementReport} from '../src/services/managementReport.js';
import {createConfiguredInsightService} from '../src/services/insightProvider.js';
import {createOllamaInsightService} from '../src/services/ollamaInsights.js';
import {selectionSchema,insightMessages} from '../src/services/managementInsights.js';
const row={total_requests:'10',eligible_requests:'8',completed_requests:'3',outstanding_requests:'5',pending_approval:'2',approved_unscheduled:'1',past_due_requests:'4',missing_estimates:'1',estimated_cost_rm:'2100.25',draft_requests:'1',rejected_requests:'1',cancelled_requests:'0'};
const report=await managementReport({query:async()=>({rows:[row]})},{from:'2026-10-01',to:'2026-10-31'}),actor={id:'1',role:'MANAGEMENT'};
const env={AI_ENABLED:'true',AI_RUNTIME:'ollama',AI_BASE_URL:'http://127.0.0.1:11434/v1',AI_DEFAULT_MODEL:'qwen3-8b'};
const selection={observations:[{metric_id:'pending_approval',action_id:'review_approvals'}]};
function fixture({failure,gate,slow=false,envPatch={},gpu=true}={}){
 let resident=null;const calls=[];
 const fetchImpl=async(url,options={})=>{
  const body=options.body?JSON.parse(options.body):undefined,path=new URL(url).pathname;calls.push({path,body,options});assert.equal(options.redirect,'error');
  const json=data=>new Response(JSON.stringify(data));
  if(path==='/api/ps')return json({models:resident?[{name:resident,size_vram:gpu?1000000:0}]:[]});
  if(path==='/api/tags')return json({models:['qwen3:4b','qwen3:8b','gemma4:12b','custom'].map(name=>({name,digest:'a'.repeat(64)}))});
  if(path==='/api/generate'){resident=null;return json({done:true});}
  assert.equal(path,'/api/chat');
  if(slow)await new Promise((resolve,reject)=>options.signal.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')),{once:true}));
  if(gate)await gate;if(failure==='http')return new Response('private-provider-secret',{status:503});
  resident=body.model;return json({done:true,done_reason:'stop',message:{content:JSON.stringify(failure==='invalid'?{observations:[]}:selection)}});
 };
 return {calls,service:createConfiguredInsightService({env:{...env,...envPatch},fetchImpl})};
}
const evaluate={evaluation:true};
test('one native generation supplies the final validated answer, without duplicate warm-up',async()=>{
 const f=fixture(),out=await f.service.generate(report,actor,'qwen3-4b',evaluate);assert.equal(out.source,'ai');assert.equal(out.model,'qwen3:4b');assert.equal(out.observations[0].fact,'Awaiting approval: 2.');
 const calls=f.calls.filter(c=>c.path==='/api/chat');assert.equal(calls.length,1);assert.deepEqual(calls[0].body.messages,insightMessages(report));assert.deepEqual(calls[0].body.format,selectionSchema(report));assert.equal(calls[0].body.think,false);assert.equal(calls[0].body.options.num_predict,512);assert.equal(out.prompt_version,'management-focus-v2-forms/schema-v1/native-single-v1');assert.equal(f.service.catalog().models[0].prompt_version,out.prompt_version);
});
test('cached results bypass model residency, loading and all provider calls',async()=>{
 const f=fixture();await f.service.generate(report,actor,'qwen3-8b',evaluate);const count=f.calls.length,cached=await f.service.generate(report,actor,'qwen3-8b');assert.equal(cached.cached,true);assert.equal(cached.attempted,false);assert.equal(f.calls.length,count);
});
test('ordinary requests never wait for a cold model; explicit evaluation may switch models',async()=>{
 const f=fixture(),cold=await f.service.generate(report,actor,'qwen3-8b');assert.equal(cold.reason,'cold_model');assert.equal(f.calls.filter(c=>c.path==='/api/chat').length,0);
 for(const id of ['qwen3-8b','gemma-4-12b','qwen3-4b'])assert.equal((await f.service.generate(report,actor,id,evaluate)).source,'ai');assert.deepEqual(f.calls.filter(c=>c.path==='/api/generate').map(c=>c.body.model),['qwen3:8b','gemma4:12b']);assert.equal(f.calls.filter(c=>c.path==='/api/chat').length,3);
});
test('all loading and generation share one capacity slot, released on completion',async()=>{
 let release;const gate=new Promise(r=>{release=r}),f=fixture({gate});const first=f.service.generate(report,actor,'qwen3-8b',evaluate);await new Promise(r=>setTimeout(r,0));assert.equal((await f.service.generate(report,{id:'2',role:'ADMIN'},'qwen3-4b',evaluate)).reason,'busy');release();assert.equal((await first).source,'ai');assert.equal((await f.service.generate(report,actor,'qwen3-4b',evaluate)).source,'ai');
});
test('timeouts, invalid responses and CPU residency yield labelled standard summaries',async()=>{
 for(const failure of ['http','invalid']){const f=fixture({failure}),out=await f.service.generate(report,actor,'qwen3-8b',evaluate);assert.equal(out.source,'rules');assert.equal(out.reason,'unavailable');assert.equal(out.attempted,true);assert.ok(!JSON.stringify(out).includes('private-provider-secret'));}
 const f=fixture({slow:true,envPatch:{AI_EVALUATION_TIMEOUT_MS:'100'}}),started=Date.now(),out=await f.service.generate(report,actor,'qwen3-8b',evaluate);assert.equal(out.reason,'deadline_exceeded');assert.ok(Date.now()-started<1000);assert.equal((await fixture({gpu:false}).service.generate(report,actor,'qwen3-8b',evaluate)).source,'rules');
});
test('background preparation is reused, and model versions are enforced',async()=>{
 const f=fixture();await f.service.prepareDefault(report);assert.equal((await f.service.generate(report,actor)).source,'ai');assert.equal(f.calls.filter(c=>c.path==='/api/chat').length,1);
 const mismatch=fixture({envPatch:{AI_QWEN3_8B_REVISION:'b'.repeat(64)}});assert.equal((await mismatch.service.generate(report,actor,'qwen3-8b',evaluate)).source,'rules');assert.equal(mismatch.calls.some(c=>c.path==='/api/chat'),false);
 const custom=fixture({envPatch:{AI_MODEL:'custom',AI_DEFAULT_MODEL:undefined}});assert.equal((await custom.service.generate(report,actor,undefined,evaluate)).model,'custom');
});
test('invalid configuration and IDs fail before inference',async()=>{
 for(const patch of [{AI_ENABLED:'false'},{AI_QWEN3_8B_BASE_URL:'http://unapproved.example/v1'}]){const f=fixture({envPatch:patch});assert.equal((await f.service.generate(report,actor,'qwen3-8b',evaluate)).attempted,false);assert.equal(f.calls.length,0);}
 const f=fixture();await assert.rejects(f.service.generate(report,actor,'bad'),e=>e.status===400);assert.equal(f.calls.length,0);assert.throws(()=>createOllamaInsightService({env:{...env,AI_LOAD_TIMEOUT_MS:'0'}}),/AI_LOAD_TIMEOUT_MS/);
});
