import {Router,raw} from 'express';
import {allow} from './auth.js';
import {check} from './errors.js';
import {id} from './validation.js';
import {submitCarrierPod,podViewForStaff} from './services/podSubmission.js';
import {saveUploadForStaff,deleteUploadForStaff,VIDEO_LIMIT_BYTES} from './services/podUploads.js';
import {readMedia} from './services/podMedia.js';
import {renderPodPage} from './services/podPage.js';

// Mounted after staff bearer authentication. Never expose these as public driver routes.
export function carrierPodRouter(pool) {
  const router=Router();
  router.use('/schedules/:id/carrier-pod',allow('LOGISTICS'));
  router.get('/schedules/:id/carrier-pod',async(req,res)=>res.json(await podViewForStaff(pool,id(req.params.id),req.user)));
  router.get('/schedules/:id/carrier-pod/form',async(req,res)=>{
    const page=await renderPodPage(pool,null,{staff:req.user,scheduleId:id(req.params.id)});
    res.json({markup:page.markup??null,config:page.config??null});
  });
  router.get('/schedules/:id/carrier-pod/media/:file',async(req,res)=>{
    const view=await podViewForStaff(pool,id(req.params.id),req.user),mid=id(req.params.file);
    check(view.media.some(m=>String(m.id)===mid),404,'Media not found');
    const media=await readMedia(pool,mid);res.set({'Content-Disposition':'inline','Content-Security-Policy':"sandbox; default-src 'none'",'X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin'}).type(media.mime).send(media.bytes);
  });
  router.post('/schedules/:id/carrier-pod/media',raw({type:'application/octet-stream',limit:VIDEO_LIMIT_BYTES}),async(req,res)=>{
    check(req.is('application/octet-stream'),415,'Upload the file as application/octet-stream');
    res.status(201).json(await saveUploadForStaff(pool,id(req.params.id),req.user,req.body));
  });
  router.delete('/schedules/:id/carrier-pod/media/:file',async(req,res)=>res.json(await deleteUploadForStaff(pool,id(req.params.id),req.user,id(req.params.file))));
  router.post('/schedules/:id/carrier-pod/submit',async(req,res)=>res.json(await submitCarrierPod(pool,req.user,id(req.params.id),req.body)));
  return router;
}
