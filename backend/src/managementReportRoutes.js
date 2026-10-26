import { Router } from 'express';
import { check } from './errors.js';
import { bodyObject } from './validation.js';
import { reportPeriod, managementReport } from './services/managementReport.js';
import { standardSummary, auditedInsight } from './services/managementInsights.js';
import {createConfiguredInsightService} from './services/insightProvider.js';
import {insightJobRouter} from './services/insightJobs.js';
import {randomUUID} from 'node:crypto';

// Mounted after bearer authentication and Management/Admin authorization.
export function managementReportRouter(db, service = createConfiguredInsightService()) {
  const router = Router();
  router.get('/models',(req,res)=>res.json(service.catalog?.()??{default_model_id:null,models:[],comparison_model_ids:[]}));
  router.get('/models/status',(req,res)=>res.json(service.status?.()??{phase:'idle',model_id:null,message:'Choose a model to generate insights.'}));
  router.use('/insights',insightJobRouter(db,service));
  router.get('/', async (req, res) => {
    const report = await managementReport(db, reportPeriod(req.query));
    res.json({report, insight: standardSummary(report, 'standard')});
  });
  router.post('/insights', async (req, res) => {
    bodyObject(req.body,['from','to','model_id']);
    const modelId=service.resolveModel?service.resolveModel(req.body.model_id):undefined;
    check(service.resolveModel||req.body.model_id===undefined,400,'Model selection is not configured');
    const report = await managementReport(db, reportPeriod({from:req.body.from,to:req.body.to}));
    res.json({report, insight: await auditedInsight(db, service, report, req.user,modelId)});
  });
  router.post('/insights/compare',async(req,res)=>{
    const period=reportPeriod(req.body);
    check(service.comparisonModelIds,400,'Model comparison is not configured');
    const report=await managementReport(db,period),results=[];
    for(const modelId of service.comparisonModelIds()){
      if(res.destroyed)return;
      results.push(await auditedInsight(db,service,report,req.user,modelId,{refresh:true}));
    }
    res.json({report,insight:standardSummary(report,'standard'),comparison:{id:randomUUID(),snapshot_id:report.snapshot_id,
      execution:'sequential',cache_policy:'fresh',results}});
  });
  router.post('/insights/:runId/feedback', async (req, res) => {
    check(/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(req.params.runId), 400, 'Invalid insight ID');
    bodyObject(req.body, ['rating']);
    check(['useful', 'needs_work'].includes(req.body.rating), 400, 'Invalid rating');
    const result = await db.query('UPDATE ai_insight_runs SET feedback=$1,feedback_at=NOW() WHERE id=$2 AND actor_id=$3 RETURNING id', [req.body.rating, req.params.runId, req.user.id]);
    check(result.rowCount === 1, 404, 'Insight not found');
    res.json({saved: true});
  });
  return router;
}
