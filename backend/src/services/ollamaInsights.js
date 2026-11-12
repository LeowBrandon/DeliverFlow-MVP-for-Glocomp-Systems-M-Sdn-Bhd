import {createModelInsightService,INSIGHT_MODELS} from './insightModels.js';
import {aiConfig,standardSummary,selectionSchema,insightMessages,validateSelection,PROMPT_VERSION} from './managementInsights.js';

// One generation per request, one shared GPU slot, and cache lookup before any loading.
export function createOllamaInsightService({env=process.env,fetchImpl=fetch,clock=Date.now}={}) {
 const settings={...env,AI_REASONING_EFFORT:env.AI_REASONING_EFFORT??'none',AI_RESPONSE_FORMAT:'json_schema'};
 const original=createModelInsightService({env:settings,fetchImpl,clock});
 const profiles=original.catalog().models.map(p=>{
  const spec=INSIGHT_MODELS.find(m=>m.id===p.id),prefix=spec?.prefix;
  const config=aiConfig({...settings,AI_MODEL:p.served_model,AI_BASE_URL:(prefix&&settings[prefix+'_BASE_URL'])??settings.AI_BASE_URL,AI_API_KEY:(prefix&&settings[prefix+'_API_KEY'])??settings.AI_API_KEY});
  return {...p,config,model:p.served_model,expectedRevision:p.revision};
 });
 const limit=(key,value,min,max)=>{const n=Number(settings[key]??value);if(!Number.isInteger(n)||n<min||n>max)throw new Error(key+' is outside the supported time budget');return n;};
 const loadTimeout=limit('AI_LOAD_TIMEOUT_MS',240000,1000,300000),interactiveTimeout=limit('AI_INTERACTIVE_TIMEOUT_MS',10000,100,30000),evaluationTimeout=limit('AI_EVALUATION_TIMEOUT_MS',30000,100,300000);
 const cache=new Map(),rate=new Map(),prepared=new Map();let active=false;
 const progress={phase:'idle',model_id:null,message:'Standard reports are available without waiting for AI.'};
 const update=(phase,p,message)=>Object.assign(progress,{phase,model_id:p?.id??null,message});
 const schemaVersion=PROMPT_VERSION+'/schema-v1/native-single-v1';
 const reportKey=(p,r)=>p.id+'|'+(p.expectedRevision??'unversioned')+'|'+r.snapshot_id+'|'+schemaVersion;
 async function native(p,path,payload,signal){
  if(!p.config.endpoint.endsWith('/v1/chat/completions'))throw new Error('Ollama requires an API base ending in /v1');
  const base=p.config.endpoint.slice(0,-'/v1/chat/completions'.length);
  const response=await fetchImpl(base+path,{method:payload===undefined?'GET':'POST',redirect:'error',headers:{'Content-Type':'application/json',...(p.config.key?{Authorization:'Bearer '+p.config.key}:{})},body:payload===undefined?undefined:JSON.stringify(payload),signal});
  if(!response.ok)throw new Error('Model runtime request failed');const out=await response.json();if(out.error)throw new Error('Model runtime request failed');return out;
 }
 // Each invocation closes over its own report; no shared mutable prompt state.
 async function infer(p,report,allowCold,signal,onInference){
  const running=await native(p,'/api/ps',undefined,signal),resident=running.models?.some(m=>(m.name??m.model)===p.model);
  if(!resident&&!allowCold){const error=new Error('Model is cold');error.code='COLD_MODEL';throw error;}
  const inventory=await native(p,'/api/tags',undefined,signal);
  if(p.expectedRevision&&!inventory.models?.some(m=>(m.name??m.model)===p.model&&m.digest?.replace(/^sha256:/,'')===p.expectedRevision.replace(/^sha256:/,'')))throw new Error('Model revision differs from the evaluated configuration');
  if(!inventory.models?.some(m=>(m.name??m.model)===p.model))throw new Error('Requested model is not downloaded');
  if(!resident){
   update('loading',p,'Loading '+p.label+' for evaluation. Standard reports remain available.');
   for(const current of running.models??[])await native(p,'/api/generate',{model:current.name??current.model,stream:false,keep_alive:0},signal);
  }
  onInference();update('generating',p,'Generating review topics with '+p.label+'…');
  const output=await native(p,'/api/chat',{model:p.model,stream:false,keep_alive:-1,think:false,options:{num_ctx:4096,num_predict:512,temperature:0},format:selectionSchema(report),messages:insightMessages(report)},signal);
  if(output.done!==true||output.done_reason!=='stop'||output.message?.tool_calls)throw new Error('Incomplete model output');
  const observations=validateSelection(output.message?.content,report),loaded=await native(p,'/api/ps',undefined,signal);
  if(!loaded.models?.some(m=>(m.name??m.model)===p.model&&m.size_vram>0))throw new Error('Selected model is not resident on the GPU');
  return {source:'ai',advisory_only:true,reason:null,message:'AI selected review topics. Figures and approved actions come from the report; review before acting.',observations,summary:observations.map(o=>o.fact).join(' '),
   model_id:p.id,model_label:p.label,model:p.model,model_revision:p.expectedRevision??null,prompt_version:schemaVersion,cached:false,attempted:true,preparation_attempted:!resident,
   load_ms:Number(output.load_duration??0)/1e6,usage:{prompt_tokens:output.prompt_eval_count??null,completion_tokens:output.eval_count??null}};
 }
 const service={resolveModel:original.resolveModel,catalog:()=>({...original.catalog(),models:original.catalog().models.map(p=>({...p,prompt_version:schemaVersion})),interactive_timeout_ms:interactiveTimeout,evaluation_timeout_ms:evaluationTimeout,cold_policy:'Ordinary requests use a resident model; evaluation may load a model.'}),comparisonModelIds:original.comparisonModelIds,status:()=>({...progress}),
  async generate(report,actor,modelId,options={}){
   const p=profiles.find(p=>p.id===original.resolveModel(modelId)),started=clock(),key=actor.id+'|'+actor.role+'|'+reportKey(p,report);
   if(!p.config.enabled||p.config.invalid||!report.metrics.some(m=>['eligible_requests','reviewed_scanned_forms'].includes(m.id)&&m.value>0))return original.generate(report,actor,p.id,options);
   const fallback=(reason,attempted=false)=>({...standardSummary(report,reason),model_id:p.id,model_label:p.label,model:p.model,model_revision:p.expectedRevision??null,prompt_version:schemaVersion,attempted,cached:false,elapsed_ms:Math.max(0,clock()-started)});
   const hit=cache.get(key);
   if(!options.refresh&&hit&&hit.expires>clock())return {...hit.result,cached:true,attempted:false,elapsed_ms:Math.max(0,clock()-started)};
   if(active)return fallback('busy');
   const warm=prepared.get(reportKey(p,report));
   if(!options.refresh&&warm&&warm.expires>clock()){
    const result={...warm.result,cached:true,attempted:false,elapsed_ms:Math.max(0,clock()-started)};cache.set(key,{result,expires:warm.expires});return result;
   }
   const rateKey=actor.id+'|'+p.id,last=rate.get(rateKey);
   if(last!==undefined&&clock()-last<10000)return fallback('rate_limited');
   active=true;let attempted=false;const budget=options.evaluation===true?evaluationTimeout:interactiveTimeout,controller=new AbortController(),timer=setTimeout(()=>controller.abort(),budget);
   try{
    const result=await infer(p,report,options.evaluation===true,controller.signal,()=>{attempted=true;rate.set(rateKey,clock());});
    const value={...result,elapsed_ms:Math.max(0,clock()-started),deadline_ms:budget};cache.set(key,{result:value,expires:clock()+p.config.cacheMs});
    if(cache.size>128)cache.delete(cache.keys().next().value);if(rate.size>256)rate.delete(rate.keys().next().value);
    update('ready',p,p.label+' is ready.');return value;
   }catch(error){
    const reason=error.code==='COLD_MODEL'?'cold_model':controller.signal.aborted?'deadline_exceeded':'unavailable';
    update(reason==='cold_model'?'idle':'unavailable',p,reason==='cold_model'?'Selected model is not loaded. Use the standard summary or explicitly evaluate that model.':'AI did not finish within the available budget or returned an invalid result. Standard reports remain available.');
    return {...fallback(reason,attempted),preparation_failed:true,deadline_ms:budget};
   }finally{clearTimeout(timer);active=false;}
  },
  async prepareDefault(report){
   const p=profiles.find(p=>p.id===original.resolveModel());if(active||!p.config.enabled||p.config.invalid||!report.metrics.some(m=>['eligible_requests','reviewed_scanned_forms'].includes(m.id)&&m.value>0))return;
   active=true;const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),loadTimeout);
   try{const result=await infer(p,report,true,controller.signal,()=>{});prepared.set(reportKey(p,report),{result,expires:clock()+p.config.cacheMs});if(prepared.size>8)prepared.delete(prepared.keys().next().value);update('ready',p,p.label+' is ready.');}
   catch(error){update('unavailable',p,'Default model is unavailable; standard reports remain available.');throw error;}
   finally{clearTimeout(timer);active=false;}
  }
 };
 return service;
}
