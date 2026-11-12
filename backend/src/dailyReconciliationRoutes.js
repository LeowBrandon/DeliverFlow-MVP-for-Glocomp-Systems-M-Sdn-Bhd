import {Router} from 'express';
import {check} from './errors.js';
import {bodyObject,date,id} from './validation.js';
import {dailyReport,setRetryDate,reportReturn,saveSnapshot,staff} from './services/dailyReconciliation.js';
export function dailyReconciliationRouter(db){
 const router=Router();
 router.get('/',async(req,res)=>{bodyObject(req.query,['date']);res.set('Cache-Control','no-store').json(await dailyReport(db,req.user,date(req.query.date)));});
 router.post('/retry-date/:key',async(req,res)=>{check(/^(batch|request):[1-9]\d{0,17}$/.test(req.params.key),400,'Invalid delivery key');res.json(await setRetryDate(db,req.user,req.params.key,req.body));});
 router.post('/driver-return',async(req,res)=>res.json(await reportReturn(db,req.user,req.body)));
 router.post('/snapshots',async(req,res)=>{bodyObject(req.body,['date']);res.status(201).json(await saveSnapshot(db,req.user,date(req.body.date)));});
 router.get('/snapshots',async(req,res)=>{check(staff(req.user),403,'Reconciliation role required');bodyObject(req.query,['date']);res.json({snapshots:(await db.query('SELECT id,report_day,created_at,sha256 FROM daily_reconciliation_snapshots WHERE report_day=$1 ORDER BY id DESC LIMIT 100',[date(req.query.date)])).rows});});
 router.get('/snapshots/:id',async(req,res)=>{check(staff(req.user),403,'Reconciliation role required');const row=(await db.query('SELECT * FROM daily_reconciliation_snapshots WHERE id=$1',[id(req.params.id)])).rows[0];check(row,404,'Snapshot not found');res.set('Cache-Control','no-store').json(row);});
 return router;
}
