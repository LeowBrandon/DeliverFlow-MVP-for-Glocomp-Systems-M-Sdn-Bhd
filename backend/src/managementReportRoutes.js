import { Router } from 'express';
import { check } from './errors.js';
import { bodyObject } from './validation.js';
import { reportPeriod, managementReport } from './services/managementReport.js';
import { standardSummary, auditedInsight } from './services/managementInsights.js';
import {createConfiguredInsightService} from './services/insightProvider.js';
import {insightJobRouter} from './services/insightJobs.js';
import {qualityCatalog,authorizeInsight,saveFeedback,feedbackQueue,reviewFeedback} from './services/insightQuality.js';
import {randomUUID} from 'node:crypto';
import {performanceDashboard,saveDecisionReview} from './services/modelPerformance.js';

// Mounted after bearer authentication and Management/Admin authorization.
export function managementReportRouter(db, service = createConfiguredInsightService()) {
  const router = Router();
  router.get('/evaluation',async(req,res)=>res.json(await performanceDashboard(db,service)));
  router.post('/insights/:runId/decision-review',async(req,res)=>{
    check(/^[a-f0-9-]{36}$/.test(req.params.runId),400,'Invalid insight ID');
    res.json(await saveDecisionReview(db,req.user,req.params.runId,req.body));
  });
  router.get('/models',async(req,res)=>res.json(service.catalog?await qualityCatalog(db,service):{default_model_id:null,models:[],comparison_model_ids:[]}));
  router.get('/insights/feedback',async(req,res)=>res.json({feedback:await feedbackQueue(db)}));
  router.post('/insights/:runId/review',async(req,res)=>{check(/^[a-f0-9-]{36}$/.test(req.params.runId),400,'Invalid insight ID');res.json(await reviewFeedback(db,req.user,req.params.runId,req.body));});
  router.get('/models/status',(req,res)=>res.json(service.status?.()??{phase:'idle',model_id:null,message:'Choose a model to generate insights.'}));
  router.use('/insights',insightJobRouter(db,service));
  router.get('/', async (req, res) => {
    const report = await managementReport(db, reportPeriod(req.query));
    res.json({report, insight: standardSummary(report, 'standard')});
  });
  router.post('/insights', async (req, res) => {
    bodyObject(req.body,['from','to','model_id','evaluation']);
    const modelId=service.resolveModel?service.resolveModel(req.body.model_id):undefined;
    check(service.resolveModel||req.body.model_id===undefined,400,'Model selection is not configured');
    reportPeriod({from:req.body.from,to:req.body.to});
    await authorizeInsight(db,service,req.body);
    const report = await managementReport(db, reportPeriod({from:req.body.from,to:req.body.to}));
    res.json({report,baseline:standardSummary(report,'standard'), insight: await auditedInsight(db, service, report, req.user,modelId,{evaluation:req.body.evaluation===true})});
  });
  router.post('/insights/compare',async(req,res)=>{
    bodyObject(req.body,['from','to','evaluation']);
    const period=reportPeriod({from:req.body.from,to:req.body.to});
    await authorizeInsight(db,service,{...req.body,mode:'compare'});
    check(service.comparisonModelIds,400,'Model comparison is not configured');
    const report=await managementReport(db,period),results=[];
    for(const modelId of service.comparisonModelIds()){
      if(res.destroyed)return;
      results.push(await auditedInsight(db,service,report,req.user,modelId,{refresh:true,evaluation:req.body.evaluation===true}));
    }
    res.json({report,insight:standardSummary(report,'standard'),comparison:{id:randomUUID(),snapshot_id:report.snapshot_id,
      execution:'sequential',cache_policy:'fresh',results}});
  });
  router.post('/insights/:runId/feedback', async (req, res) => {
    check(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(req.params.runId), 400, 'Invalid insight ID');
    res.json(await saveFeedback(db,req.user,req.params.runId,req.body));
  });
  return router;
}
