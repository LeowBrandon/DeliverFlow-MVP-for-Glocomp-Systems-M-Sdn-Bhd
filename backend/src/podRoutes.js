import {Router,raw} from 'express';
import {randomBytes} from 'node:crypto';
import {renderPodPage} from './services/podPage.js';
import {podView,submitPod} from './services/podSubmission.js';
import {saveUpload,deleteUpload,VIDEO_LIMIT_BYTES} from './services/podUploads.js';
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
  router.get('/',(req,res)=>res.type('html').set('Cache-Control','no-store').send('<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><title>DeliverFlow Driver</title><h1>DeliverFlow Driver</h1><p>Open the delivery link sent by Logistics in WhatsApp to view and confirm your delivery.</p><p>An Internet connection is required. Contact Logistics if your link has expired.</p></html>'));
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
  const media=raw({type:()=>true,limit:VIDEO_LIMIT_BYTES});
  for(const [path,kind] of [['photos','PHOTO'],['videos','VIDEO']]) router.post(`/:secret/${path}`,media,async(req,res)=>res.status(201).json(await saveUpload(db,req.params.secret,req.body,kind)));
  return router;
}
