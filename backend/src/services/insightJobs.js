import {authorizeInsight} from './insightQuality.js';
import {Router} from 'express';
import {randomUUID} from 'node:crypto';
import {bodyObject} from '../validation.js';
import {check} from '../errors.js';
import {managementReport,reportPeriod} from './managementReport.js';
import {auditedInsight,standardSummary} from './managementInsights.js';

// Colab browser requests return promptly while model loading happens server-side.
// Completed results stay scoped to the requesting identity and role.
export function insightJobRouter(db,service) {
  const router=Router(),jobs=new Map();let active=null;
  router.post('/jobs',async(req,res)=>{
    bodyObject(req.body,['mode','from','to','model_id','evaluation']);
    check(['single','compare'].includes(req.body.mode),400,'Choose single generation or comparison');
    const period=reportPeriod({from:req.body.from,to:req.body.to});
    if(req.body.mode==='compare')check(req.body.model_id===undefined,400,'Comparison uses all three models');
    check(req.body.mode!=='compare'||service.comparisonModelIds,400,'Model comparison is not configured');
    const modelId=req.body.mode==='single'&&service.resolveModel?service.resolveModel(req.body.model_id):undefined;
    check(service.resolveModel||req.body.model_id===undefined,400,'Model selection is not configured');
    await authorizeInsight(db,service,req.body);
    check(!active,409,'A model request is already running. Wait for it to finish.');
    for(const [id,job] of jobs)if(job.finishedAt&&Date.now()-job.finishedAt>30*60*1000)jobs.delete(id);
    check(jobs.size<100,429,'Too many recent model requests. Try again later.');
    const job={id:randomUUID(),actor:{id:req.user.id,role:req.user.role},status:'running',createdAt:Date.now()};
    jobs.set(job.id,job);active=job.id;
    res.status(202).json({id:job.id,status:job.status});
    void(async()=>{
      try{
        const report=await managementReport(db,period);
        if(req.body.mode==='single')job.result={report,baseline:standardSummary(report,'standard'),insight:await auditedInsight(db,service,report,job.actor,modelId,{evaluation:req.body.evaluation===true})};
        else{
          const results=[];
          for(const id of service.comparisonModelIds())results.push(await auditedInsight(db,service,report,job.actor,id,{refresh:true,evaluation:req.body.evaluation===true}));
          job.result={report,insight:standardSummary(report,'standard'),comparison:{id:randomUUID(),snapshot_id:report.snapshot_id,
            execution:'sequential',cache_policy:'fresh',results}};
        }
        job.status='complete';
      }catch(error){job.status='failed';job.error=error.status&&error.status<500?error.message:'The model request could not finish. Try again.';}
      finally{job.finishedAt=Date.now();active=null;}
    })();
  });
  router.get('/jobs/:id',(req,res)=>{
    const job=jobs.get(req.params.id);
    check(job&&String(job.actor.id)===String(req.user.id)&&job.actor.role===req.user.role,404,'Model request not found');
    res.json({id:job.id,status:job.status,...(job.result?{result:job.result}:{}),...(job.error?{error:job.error}:{})});
  });
  return router;
}
