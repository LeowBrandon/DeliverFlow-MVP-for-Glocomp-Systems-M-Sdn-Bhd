// Exclusive evaluation through the current app service and validator; Ollama stays private.
import {readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createConfiguredInsightService} from '../backend/src/services/insightProvider.js';
import {standardSummary} from '../backend/src/services/managementInsights.js';
const exec=promisify(execFile),output=process.argv[2];if(!output)throw new Error('Provide a private output JSON file path');
const rawCases=await readFile(new URL('./business_cases.json',import.meta.url)),rawReference=await readFile(new URL('./business_reference.json',import.meta.url));
const cases=JSON.parse(rawCases),hash=raw=>createHash('sha256').update(raw).digest('hex');
const nativeBase=process.env.OLLAMA_API_URL??'http://127.0.0.1:11434';
if(!['http://127.0.0.1:11434','http://localhost:11434'].includes(nativeBase))throw new Error('Evaluation requires private local Ollama');
const inventory=await (await fetch(nativeBase+'/api/tags',{signal:AbortSignal.timeout(10000)})).json();
const revisions={};
for(const [tag,prefix] of [['qwen3:8b','AI_QWEN3_8B'],['qwen3:4b','AI_QWEN3_4B'],['gemma4:12b','AI_GEMMA4_12B']]){
 const item=inventory.models.find(m=>(m.name??m.model)===tag);if(!/^(sha256:)?[a-f0-9]{64}$/.test(item?.digest??''))throw new Error('Download the three selected models first');
 revisions[prefix+'_REVISION']=item.digest.replace(/^sha256:/,'');
}
const service=createConfiguredInsightService({env:{...process.env,...revisions,AI_ENABLED:'true',AI_RUNTIME:'ollama',AI_BASE_URL:nativeBase+'/v1',AI_DEFAULT_MODEL:'qwen3-8b',AI_REASONING_EFFORT:'none',AI_RESPONSE_FORMAT:'json_schema',AI_TIMEOUT_MS:'30000',AI_MAX_CONCURRENCY:'1'}});
let sourceCommit='unavailable',gpuInfo='unavailable';
try{sourceCommit=(await exec('git',['rev-parse','HEAD'],{cwd:new URL('..',import.meta.url)})).stdout.trim();}catch{}
try{sourceCommit=JSON.parse(await readFile(new URL('../../source-version.json',import.meta.url),'utf8')).commit;}catch{}
try{gpuInfo=(await exec('nvidia-smi',['--query-gpu=name,memory.total','--format=csv,noheader,nounits'])).stdout.trim();}catch{}
const data={version:'business-evaluation-v1',synthetic_only:true,client_accuracy_measured:false,started_at:new Date().toISOString(),complete:false,
 source_commit:sourceCommit,node_version:process.version,gpu:gpuInfo,prompt_version:service.catalog().models[0].prompt_version,
 cases_sha256:hash(rawCases),reference_sha256:hash(rawReference),reference_client_approved:false,cases,
 configuration:{repetitions:2,temperature:0,num_ctx:4096,max_output_tokens:512,evaluation_total_budget_ms:service.catalog().evaluation_timeout_ms,interactive_total_budget_ms:service.catalog().interactive_timeout_ms,reasoning:'none',execution:'sequential',transport:'native Ollama structured chat; one generation per request',cold_load:'Included in evaluation budget; first warmup may fall back while the model loads'},
 inventory:inventory.models.map(m=>({name:m.name??m.model,digest:m.digest,size:m.size})),results:[]};
async function checkpoint(){await writeFile(output,JSON.stringify(data,null,2),{mode:0o600});}
async function run(model,caseItem,phase,repetition){
 let peak=null,sampling=false,pending=Promise.resolve();
 const sample=()=>{if(sampling)return;sampling=true;pending=(async()=>{try{
  const n=Number((await exec('nvidia-smi',['--query-gpu=memory.used','--format=csv,noheader,nounits'])).stdout.trim().split('\n')[0]);
  if(Number.isFinite(n))peak=Math.max(peak??0,n);
 }catch{}finally{sampling=false;}})();};
 const timer=setInterval(sample,500);sample();let result;
 try{result=await service.generate(caseItem.report,{id:`synthetic-${model}-${caseItem.case_id}-${phase}-${repetition}`,role:'MANAGEMENT'},model,{refresh:true,evaluation:true});}
 finally{clearInterval(timer);await pending;}
 data.results.push({model_id:model,phase,repetition,case_id:caseItem.case_id,use_case:caseItem.use_case,result,
  standard_baseline:standardSummary(caseItem.report,'standard'),sampled_whole_gpu_peak_mib:peak,
  gpu_note:'Whole-device nvidia-smi samples every 500 ms; not exclusive model memory and may miss short peaks.'});
 await checkpoint();console.log(model,phase,caseItem.case_id,repetition,result.source);
}
await checkpoint();
for(const model of service.comparisonModelIds()){
 await run(model,cases[0],'full_generation_warmup',0);
 for(let repetition=1;repetition<=2;repetition++)for(const item of cases)await run(model,item,'scored',repetition);
 const empty={...cases[0],case_id:'empty_control',report:{...cases[0].report,snapshot_id:'empty-control',metrics:cases[0].report.metrics.map(m=>({...m,value:0}))}};
 await run(model,empty,'negative_control',0);
}
data.complete=true;data.completed_at=new Date().toISOString();await checkpoint();
