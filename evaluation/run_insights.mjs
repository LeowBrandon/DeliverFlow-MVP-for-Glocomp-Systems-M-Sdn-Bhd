// Run only while the app's inference jobs are stopped; uses the same private Ollama.
import {readFile,writeFile} from 'node:fs/promises';
import {createConfiguredInsightService} from '../backend/src/services/insightProvider.js';
const cases=JSON.parse(await readFile(new URL('./insight_cases.json',import.meta.url),'utf8'));
const output=process.argv[2];if(!output)throw new Error('Provide a private output JSON file path');
const inventory=await (await fetch('http://127.0.0.1:11434/api/tags')).json();
const revisions={};
for(const [tag,prefix] of [['qwen3:8b','AI_QWEN3_8B'],['qwen3:4b','AI_QWEN3_4B'],['gemma4:12b','AI_GEMMA4_12B']]){const item=inventory.models.find(m=>(m.name??m.model)===tag);if(!item?.digest)throw new Error('Download the three selected models first');revisions[prefix+'_REVISION']=item.digest.replace(/^sha256:/,'');}
const service=createConfiguredInsightService({env:{...process.env,...revisions,AI_ENABLED:'true',AI_RUNTIME:'ollama',AI_BASE_URL:process.env.AI_BASE_URL??'http://127.0.0.1:11434/v1',AI_DEFAULT_MODEL:'qwen3-8b',AI_REASONING_EFFORT:'none',AI_RESPONSE_FORMAT:'json_schema',AI_TIMEOUT_MS:'30000',AI_MAX_CONCURRENCY:'1'}});
const results=[];
for(const model of service.comparisonModelIds()){
 // Explicit unscored representative generation; failures are recorded, not erased.
 const warmup=await service.generate(cases[0].report,{id:'synthetic-warmup-'+model,role:'MANAGEMENT'},model,{refresh:true});
 results.push({model_id:model,phase:'full_generation_warmup',case_id:cases[0].case_id,result:warmup});
 for(let repetition=1;repetition<=2;repetition++)for(const item of cases){
  const result=await service.generate(item.report,{id:`synthetic-${model}-${item.case_id}-${repetition}`,role:'MANAGEMENT'},model,{refresh:true});
  results.push({model_id:model,case_id:item.case_id,phase:'scored',repetition,result});
  console.log(model,item.case_id,repetition,result.source);
 }
}
await writeFile(output,JSON.stringify({version:'w8-current-app-v1',synthetic_only:true,client_accuracy_measured:false,results},null,2),{mode:0o600});
