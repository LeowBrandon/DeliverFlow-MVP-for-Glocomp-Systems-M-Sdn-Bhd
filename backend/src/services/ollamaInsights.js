import {createModelInsightService,INSIGHT_MODELS} from './insightModels.js';
import {aiConfig,standardSummary,selectionSchema,insightMessages,validateSelection,PROMPT_VERSION} from './managementInsights.js';

// One shared inference slot includes loading and warm-up across all profiles.
// Generic OpenAI-compatible servers use createModelInsightService directly.
export function createOllamaInsightService({env=process.env,fetchImpl=fetch,clock=Date.now}={}) {
  const settings={...env,AI_REASONING_EFFORT:env.AI_REASONING_EFFORT??'none',AI_RESPONSE_FORMAT:env.AI_RESPONSE_FORMAT??'json_schema'};
  const original=createModelInsightService({env:settings,fetchImpl,clock});
  const profiles=INSIGHT_MODELS.map(p=>{
    const config=aiConfig({...settings,AI_MODEL:settings[p.prefix+'_MODEL']??p.tag,
      AI_BASE_URL:settings[p.prefix+'_BASE_URL']??settings.AI_BASE_URL,
      AI_API_KEY:settings[p.prefix+'_API_KEY']??settings.AI_API_KEY,
      AI_REASONING_EFFORT:settings[p.prefix+'_REASONING_EFFORT']??settings.AI_REASONING_EFFORT});
    return {...p,expectedRevision:settings[p.prefix+'_REVISION']??null,model:config.model??settings[p.prefix+'_MODEL']??p.tag,config};
  });
  if(original.catalog().models.some(p=>p.id==='configured-model'))profiles.push({id:'configured-model',label:'Existing configured model',model:settings.AI_MODEL,config:aiConfig(settings)});
  const loadTimeout=Number(settings.AI_LOAD_TIMEOUT_MS??240000);
  if(!Number.isInteger(loadTimeout)||loadTimeout<1000||loadTimeout>300000)throw new Error('AI_LOAD_TIMEOUT_MS must be between 1000 and 300000');
  let active=false,warmed=null;
  const progress={phase:'idle',model_id:null,message:settings.AI_ENABLED==='true'?'Choose a model to start.':'AI is not enabled.'};
  const update=(phase,profile,message)=>Object.assign(progress,{phase,model_id:profile?.id??null,message});
  async function native(profile,path,payload) {
    const endpoint=profile.config.endpoint;
    if(!endpoint.endsWith('/v1/chat/completions'))throw new Error('Ollama requires an API base ending in /v1');
    const base=endpoint.slice(0,-'/v1/chat/completions'.length);
    const response=await fetchImpl(base+path,{method:payload===undefined?'GET':'POST',redirect:'error',
      headers:{'Content-Type':'application/json',...(profile.config.key?{Authorization:'Bearer '+profile.config.key}:{})},
      body:payload===undefined?undefined:JSON.stringify(payload),signal:AbortSignal.timeout(loadTimeout)});
    if(!response.ok)throw new Error('Model runtime request failed');
    const data=await response.json();if(data.error)throw new Error('Model runtime request failed');return data;
  }
  async function prepare(profile,report,onInference=()=>{}) {
    const signature=profile.config.endpoint+'|'+profile.model;
    const running=await native(profile,'/api/ps');
    if(warmed===signature&&running.models?.some(m=>(m.name??m.model)===profile.model))return;
    warmed=null;update('loading',profile,`Loading ${profile.label}. This may take a few minutes.`);
    for(const current of running.models??[])await native(profile,'/api/generate',{model:current.name??current.model,stream:false,keep_alive:0});
    const inventory=await native(profile,'/api/tags');
    if(profile.expectedRevision&&!inventory.models?.some(m=>(m.name??m.model)===profile.model&&m.digest?.replace(/^sha256:/,'')===profile.expectedRevision.replace(/^sha256:/,'')))throw new Error('Model revision differs from evaluated configuration');
    if(!inventory.models?.some(m=>(m.name??m.model)===profile.model))throw new Error('Requested model is not downloaded');
    onInference();
    const output=await native(profile,'/api/chat',{model:profile.model,stream:false,keep_alive:-1,think:false,
      options:{num_ctx:4096,num_predict:512,temperature:0},format:selectionSchema(report),messages:insightMessages(report)});
    if(output.done!==true||output.done_reason!=='stop')throw new Error('Model warm-up was incomplete');
    validateSelection(output.message?.content,report);
    const loaded=await native(profile,'/api/ps');
    if(!loaded.models?.some(m=>(m.name??m.model)===profile.model&&m.size_vram>0))throw new Error('Model is not resident on the GPU');
    warmed=signature;update('ready',profile,`${profile.label} is ready.`);
  }
  const service={
    resolveModel:original.resolveModel,catalog:original.catalog,comparisonModelIds:original.comparisonModelIds,
    status:()=>({...progress}),
    async generate(report,actor,modelId,options={}) {
      const profile=profiles.find(p=>p.id===original.resolveModel(modelId)),started=clock();
      if(!profile.config.enabled||profile.config.invalid||!report.metrics.some(m=>['eligible_requests','reviewed_scanned_forms'].includes(m.id)&&m.value>0))
        return original.generate(report,actor,profile.id,options);
      const fallback=(reason,attempted=false)=>({...standardSummary(report,reason),model_id:profile.id,model_label:profile.label,
        model:profile.model,prompt_version:PROMPT_VERSION+(profile.config.structured?'/schema-v1':''),model_revision:profile.expectedRevision??null,attempted,cached:false,elapsed_ms:Math.max(0,clock()-started)});
      if(active)return fallback('busy');
      active=true;let preparationAttempted=false;
      try{
        await prepare(profile,report,()=>{preparationAttempted=true});
        update('generating',profile,`Generating insights with ${profile.label}…`);
        const result=await original.generate(report,actor,profile.id,options);
        update('ready',profile,`${profile.label} is ready.`);
        return {...result,attempted:result.attempted||preparationAttempted,preparation_attempted:preparationAttempted,
          elapsed_ms:Math.max(0,clock()-started)};
      }catch(error){
        update('unavailable',profile,`${profile.label} could not start. Try again or choose another model.`);
        console.error('Model preparation failed:',profile.id,error.name);
        return {...fallback('unavailable',preparationAttempted),preparation_failed:true};
      }finally{active=false;}
    },
    async prepareDefault(report) {
      const profile=profiles.find(p=>p.id===original.resolveModel());
      if(active||!profile.config.enabled||profile.config.invalid||!report.metrics.some(m=>['eligible_requests','reviewed_scanned_forms'].includes(m.id)&&m.value>0))return;
      active=true;
      try{await prepare(profile,report);}catch(error){update('unavailable',profile,`${profile.label} needs another attempt. Generate insights to retry.`);throw error;}finally{active=false;}
    },
  };
  return service;
}
