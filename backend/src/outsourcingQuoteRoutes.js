import {Router,raw} from 'express';
import {allow} from './auth.js';
import {check} from './errors.js';
import {id} from './validation.js';
import {QUOTE_FILE_BYTES,listQuotes,quoteDetail,createQuote,decideQuote,uploadQuoteFile,deleteQuoteFile,readQuoteFile} from './services/outsourcingQuotes.js';

export function outsourcingQuoteRouter(db) {
 const router=Router();
 router.get('/outsourcing-quotes',allow('LOGISTICS','MANAGEMENT','ADMIN'),async(req,res)=>res.json(await listQuotes(db,req.user,req.query)));
 router.get('/outsourcing-quotes/:id',allow('LOGISTICS','MANAGEMENT','ADMIN'),async(req,res)=>res.json(await quoteDetail(db,req.user,id(req.params.id))));
 router.post('/requests/:id/outsourcing-quotes',allow('LOGISTICS'),async(req,res)=>res.status(201).json(await createQuote(db,req.user,id(req.params.id),req.body)));
 router.post('/outsourcing-quotes/:id/decision',allow('MANAGEMENT'),async(req,res)=>res.json(await decideQuote(db,req.user,id(req.params.id),req.body)));
 router.post('/outsourcing-quotes/:id/files',allow('LOGISTICS'),raw({type:'application/octet-stream',limit:QUOTE_FILE_BYTES}),async(req,res)=>{
  check(req.is('application/octet-stream'),415,'Use application/octet-stream for uploads');let filename;try{filename=decodeURIComponent(req.get('X-File-Name')??'');}catch{check(false,400,'Invalid file name');}
  check(/^[1-9]\d{0,9}$/.test(req.get('X-Quote-Revision')??''),400,'Load the current quotation before uploading');
  res.status(201).json(await uploadQuoteFile(db,req.user,id(req.params.id),Number(req.get('X-Quote-Revision')),req.body,filename));
 });
 router.delete('/outsourcing-quotes/:id/files/:file',allow('LOGISTICS'),async(req,res)=>res.json(await deleteQuoteFile(db,req.user,id(req.params.id),id(req.params.file),req.body)));
 router.get('/outsourcing-quotes/:id/files/:file',allow('LOGISTICS','MANAGEMENT','ADMIN'),async(req,res)=>{
  const file=await readQuoteFile(db,req.user,id(req.params.id),id(req.params.file));res.set({'Content-Type':file.mime,'Content-Disposition':`attachment; filename="${file.filename}"`,'Content-Security-Policy':"sandbox; default-src 'none'",'X-Content-Type-Options':'nosniff'}).send(file.bytes);
 });
 return router;
}
