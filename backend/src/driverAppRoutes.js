import {Router,raw} from 'express';
import {readFile} from 'node:fs/promises';
import {randomBytes} from 'node:crypto';
import {authenticate,allow} from './auth.js';
import {bodyObject,id} from './validation.js';
import {check} from './errors.js';
import {createLoginLink,redeemLoginLink,logout,revokeAllSessions} from './services/driverLogin.js';
import {driverSession,readSessionCookie,setSessionCookie,clearSessionCookie,requireSameOrigin} from './middleware/driverSession.js';
import {listAssigned,assignedDetail} from './services/driver.js';
import {podViewForSchedule,submitPodForSchedule} from './services/podSubmission.js';
import {saveUploadForSchedule,deleteUploadForSchedule,VIDEO_LIMIT_BYTES} from './services/podUploads.js';
import {renderPodPage} from './services/podPage.js';
import {readMedia} from './services/podMedia.js';

function pageHeaders(res) {
 const nonce=res.locals.nonce??randomBytes(18).toString('base64');
 res.set({'Content-Security-Policy':`default-src 'self'; script-src 'self' 'nonce-${nonce}'; style-src 'self' 'nonce-${nonce}'; img-src 'self' data: blob:; media-src 'self' blob:; worker-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`,'Referrer-Policy':'no-referrer','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
 return nonce;
}
export function driverAppRouter(pool) {
 const router=Router(),session=driverSession(pool),legacy=driverSession(pool,{legacyBearer:true});
 router.get('/driver-login/:secret',async(req,res)=>{
  const login=await redeemLoginLink(pool,req.params.secret);
  setSessionCookie(res,login.token,login.expires_in_hours*3600,req);
  res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer'}).redirect(302,'/api/driver/app');
 });
 router.get('/driver-app',(_,res)=>res.redirect(302,'/api/driver/app'));
 router.get('/driver/app',async(req,res)=>{
  const nonce=pageHeaders(res),html=await readFile(new URL('../public/driver.html',import.meta.url),'utf8');
  res.type('html').send(html.replaceAll('<style>',`<style nonce="${nonce}">`).replaceAll('<script>',`<script nonce="${nonce}">`));
 });
 router.get('/driver/manifest.webmanifest',(_,res)=>res.type('application/manifest+json').json({id:'/api/driver/',name:'DeliverFlow Driver',short_name:'DeliverFlow',start_url:'/api/driver/app',scope:'/api/driver/',display:'standalone',background_color:'#f6f6f6',theme_color:'#c51e2f',icons:[192,512].map(n=>({src:`/pod/icon-${n}.png`,sizes:`${n}x${n}`,type:'image/png'}))}));
 router.get('/driver/sw.js',(_,res)=>res.type('application/javascript').set('Cache-Control','no-cache').send(`self.addEventListener('fetch',event=>{const url=new URL(event.request.url);if(event.request.mode==='navigate'&&url.origin===self.location.origin&&url.pathname.startsWith('/api/driver/'))event.respondWith(fetch(event.request).catch(()=>new Response('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>DeliverFlow Driver</title><h1>You are offline</h1><p>Reconnect and open the driver app again. Deliveries and uploads require an Internet connection.</p>',{status:503,headers:{'Content-Type':'text/html','Cache-Control':'no-store'}})));});`));
 router.get('/driver/me',session,(req,res)=>res.json({driver_id:req.driver.driver_id,full_name:req.driver.full_name}));
 router.post('/driver/logout',requireSameOrigin,async(req,res)=>{bodyObject(req.body??{},[]);await logout(pool,readSessionCookie(req));clearSessionCookie(res,req);res.json({logged_out:true});});
 router.get('/driver/deliveries',legacy,async(req,res)=>res.json(await listAssigned(pool,{id:req.driver.driver_id},req.query.tab??'today')));
 router.get('/driver/deliveries/:id',legacy,async(req,res)=>res.json(await assignedDetail(pool,{id:req.driver.driver_id},id(req.params.id))));
 // Every cookie-authenticated page/API is mounted before staff bearer middleware.
 router.get('/driver/deliveries/:id/page',session,async(req,res)=>{
  const nonce=pageHeaders(res),page=await renderPodPage(pool,null,{nonce,session:req.driver,scheduleId:id(req.params.id)});
  res.status(page.status).type('html').send(page.html);
 });
 router.get('/driver/deliveries/:id/pod',session,async(req,res)=>res.json(await podViewForSchedule(pool,id(req.params.id),req.driver)));
 router.get('/driver/deliveries/:id/media/:mid',session,async(req,res)=>{
  const view=await podViewForSchedule(pool,id(req.params.id),req.driver),mid=id(req.params.mid);
  check(view.media.some(m=>String(m.id)===mid),404,'Media not found');
  const file=await readMedia(pool,mid);res.set({'Content-Disposition':'inline','Content-Security-Policy':"sandbox; default-src 'none'",'X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin'}).type(file.mime).send(file.bytes);
 });
 router.post('/driver/deliveries/:id/media',session,requireSameOrigin,raw({type:()=>true,limit:VIDEO_LIMIT_BYTES}),async(req,res)=>res.status(201).json(await saveUploadForSchedule(pool,id(req.params.id),req.driver,req.body)));
 router.delete('/driver/deliveries/:id/media/:mid',session,requireSameOrigin,async(req,res)=>res.json(await deleteUploadForSchedule(pool,id(req.params.id),req.driver,id(req.params.mid))));
 router.post('/driver/deliveries/:id/submit',session,requireSameOrigin,async(req,res)=>res.json(await submitPodForSchedule(pool,id(req.params.id),req.driver,req.body)));
 for(const [path,work] of [['login-link',createLoginLink],['revoke-sessions',revokeAllSessions]])router.post(`/drivers/:id/${path}`,authenticate(pool),allow('LOGISTICS','MANAGEMENT','ADMIN'),async(req,res)=>{
  bodyObject(req.body??{},[]);res.status(path==='login-link'?201:200).json(await work(pool,req.user,id(req.params.id)));
 });
 return router;
}
