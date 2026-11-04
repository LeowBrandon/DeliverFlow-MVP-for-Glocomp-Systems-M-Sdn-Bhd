import { Router } from 'express';
import { check } from './errors.js';
import { bodyObject } from './validation.js';
import { reportPeriod, managementReport } from './services/managementReport.js';
import { createInsightService, standardSummary, auditedInsight } from './services/managementInsights.js';
import {excelReport,pdfReport,exportMime} from './services/reportExport.js';

// Mounted after bearer authentication and Management/Admin authorization.
export function managementReportRouter(db, service = createInsightService()) {
  const router = Router();
  router.post('/export/:format',async(req,res)=>{
    const format=req.params.format;check(Object.hasOwn(exportMime,format),400,'Choose PDF or Excel');
    bodyObject(req.body,['from','to','region','snapshot_id']);
    check(typeof req.body.snapshot_id==='string'&&/^[a-f0-9]{64}$/.test(req.body.snapshot_id),400,'Load a report before exporting');
    const report=await managementReport(db,reportPeriod({from:req.body.from,to:req.body.to,region:req.body.region}));
    check(report.snapshot_id===req.body.snapshot_id,409,'Report data changed. Reload the report before exporting.');
    const bytes=await (format==='pdf'?pdfReport(report):excelReport(report));
    res.set({'Content-Type':exportMime[format],'Content-Disposition':`attachment; filename="DeliverFlow-${report.period.from}-${report.period.to}.${format}"`,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}).send(bytes);
  });
  router.get('/', async (req, res) => {
    const report = await managementReport(db, reportPeriod(req.query));
    res.json({report, insight: standardSummary(report, 'standard')});
  });
  router.post('/insights', async (req, res) => {
    const report = await managementReport(db, reportPeriod(req.body));
    res.json({report, insight: await auditedInsight(db, service, report, req.user)});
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
