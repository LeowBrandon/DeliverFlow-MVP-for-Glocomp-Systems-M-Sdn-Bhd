import {Router,raw} from 'express';
import {randomBytes} from 'node:crypto';
import {renderPodPage} from './services/podPage.js';
import {podView,submitPod} from './services/podSubmission.js';
import {saveUpload,VIDEO_LIMIT_BYTES} from './services/podUploads.js';

export function podPageRouter(db,{demo=false}={}) {
  const router=Router();
  router.get('/:secret',async(req,res)=>{
    const nonce=res.locals.nonce ?? randomBytes(18).toString('base64');
    res.set({'Content-Security-Policy':`default-src 'self'; script-src 'self' 'nonce-${nonce}'; style-src 'self' 'nonce-${nonce}'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`,'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'});
    const page=await renderPodPage(db,req.params.secret,{nonce,demo});
    res.status(page.status).type('html').send(page.html);
  });
  return router;
}

export function podApiRouter(db) {
  const router=Router();
  router.get('/:secret',async(req,res)=>res.json(await podView(db,req.params.secret)));
  router.post('/:secret/submit',async(req,res)=>res.json(await submitPod(db,req.params.secret,req.body)));
  const media=raw({type:()=>true,limit:VIDEO_LIMIT_BYTES});
  for(const [path,kind] of [['photos','PHOTO'],['videos','VIDEO']]) router.post(`/:secret/${path}`,media,async(req,res)=>res.status(201).json(await saveUpload(db,req.params.secret,req.body,kind)));
  return router;
}
