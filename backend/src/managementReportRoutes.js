import { Router } from 'express';
import { check } from './errors.js';
import { bodyObject } from './validation.js';
import { reportPeriod, managementReport } from './services/managementReport.js';
import { createInsightService, standardSummary, auditedInsight } from './services/managementInsights.js';

// Mounted after bearer authentication and Management/Admin authorization.
export function managementReportRouter(db, service = createInsightService()) {
  const router = Router();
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
