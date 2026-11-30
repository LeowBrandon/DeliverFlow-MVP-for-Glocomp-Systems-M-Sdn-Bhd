import {Router,raw} from 'express';
import {allow} from './auth.js';
import {check} from './errors.js';
import {bodyObject} from './validation.js';
import {previewImport,confirmImport,importHistory,importDetail} from './services/requestImports.js';
import {importTemplate,IMPORT_BYTES} from './services/requestImportFile.js';

export function requestImportRouter(pool) {
  const router=Router();router.use(allow('SALES','PROCUREMENT','PRODUCT'));
  router.get('/template',async(req,res)=>{
    bodyObject(req.query,['format']);const format=req.query.format??'xlsx';
    const bytes=await importTemplate(format);
    res.set({'Content-Type':format==='csv'?'text/csv; charset=utf-8':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','Content-Disposition':`attachment; filename="deliverflow-request-template.${format}"`}).send(bytes);
  });
  router.get('/',async(req,res)=>{bodyObject(req.query,[]);res.json(await importHistory(pool,req.user));});
  router.post('/preview',raw({type:'application/octet-stream',limit:IMPORT_BYTES}),async(req,res)=>{
    check(req.is('application/octet-stream'),415,'Upload the file as application/octet-stream');
    let filename;try{filename=decodeURIComponent(req.get('X-File-Name')??'');}catch{check(false,400,'Invalid file name');}
    res.json(await previewImport(pool,req.user,req.body,filename));
  });
  router.get('/:id',async(req,res)=>res.json(await importDetail(pool,req.user,req.params.id)));
  router.post('/:id/confirm',async(req,res)=>res.json(await confirmImport(pool,req.user,req.params.id,req.body)));
  return router;
}
