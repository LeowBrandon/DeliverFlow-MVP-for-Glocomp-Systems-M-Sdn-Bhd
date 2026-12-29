import {Router,raw} from 'express';
import {randomBytes} from 'node:crypto';
import {renderPodPage} from './services/podPage.js';
import {podView,submitPod} from './services/podSubmission.js';
import {saveUpload,deleteUpload,PHOTO_LIMIT_BYTES,VIDEO_LIMIT_BYTES} from './services/podUploads.js';
import {resolveLink} from './services/podLinks.js';
import {check} from './errors.js';
import {id} from './validation.js';
import {fileURLToPath} from 'node:url';

export function podPageRouter(db,{demo=false}={}) {
  const router=Router();
  for(const [name,type] of [['app.webmanifest','application/manifest+json'],['sw.js','application/javascript'],['icon-192.png','image/png'],['icon-512.png','image/png']]) {
    router.get('/'+name,(req,res)=>{
      res.type(type).set({'Cache-Control':'no-cache','X-Content-Type-Options':'nosniff'});
      res.sendFile(fileURLToPath(new URL('../public/pod/'+name,import.meta.url)));
    });
  }
  router.get('/',(req,res)=>{
    if(!res.get('Content-Security-Policy')) res.set('Content-Security-Policy',"default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    res.type('html').set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'}).send('<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><title>DeliverFlow Driver</title><h1>DeliverFlow Driver</h1><p>Open the delivery link sent by Logistics in WhatsApp to view and confirm your delivery.</p><p>An Internet connection is required. Contact Logistics if your link has expired.</p></html>');
  });
  router.get('/:secret',async(req,res)=>{
    const nonce=res.locals.nonce ?? randomBytes(18).toString('base64');
    res.set({'Content-Security-Policy':`default-src 'self'; script-src 'self' 'nonce-${nonce}'; style-src 'self' 'nonce-${nonce}'; img-src 'self' data: blob:; worker-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`,'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'});
    const page=await renderPodPage(db,req.params.secret,{nonce,demo});
    res.status(page.status).type('html').send(page.html);
  });
  return router;
}

export function podApiRouter(db) {
  const router=Router();
  router.get('/:secret',async(req,res)=>res.json(await podView(db,req.params.secret)));
  router.post('/:secret/submit',async(req,res)=>res.json(await submitPod(db,req.params.secret,req.body)));
  router.delete('/:secret/photos/:id',async(req,res)=>res.json(await deleteUpload(db,req.params.secret,id(req.params.id))));
  const requireValidLink=async(req,res,next)=>{
    const link=await resolveLink(db,req.params.secret);
    if(!link){
      if(Number(req.headers['content-length'])>0||req.headers['transfer-encoding'])res.set('Connection','close');
      check(false,404,'Link is invalid, expired or already used');
    }
    next();
  };
  for(const [path,kind,limit] of [['photos','PHOTO',PHOTO_LIMIT_BYTES],['videos','VIDEO',VIDEO_LIMIT_BYTES]]) {
    router.post(`/:secret/${path}`,requireValidLink,raw({type:()=>true,limit}),async(req,res)=>res.status(201).json(await saveUpload(db,req.params.secret,req.body,kind)));
  }
  return router;
}
