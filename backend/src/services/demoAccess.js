import {readSessionCookie,clearSessionCookie} from '../middleware/driverSession.js';
import {logout} from './driverLogin.js';
// Only mounted by the explicit isolated-demo launcher. Never part of the normal API.
import express from 'express';
import { createHash,randomBytes,timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { apiRouter } from '../routes.js';
import { hashToken } from '../auth.js';
import {podPageRouter} from '../podRoutes.js';
import {demoDriverAppLink,demoDriverLink} from './demoDriver.js';

export const demoRoles=['SALES','PROCUREMENT','PRODUCT','LOGISTICS','MANAGEMENT','ADMIN','DRIVER'];
const digest=value=>createHash('sha256').update(typeof value==='string'?value:'').digest();
const escape=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function page(content,nonce) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>DeliverFlow demo access</title><style nonce="${nonce}">body{font:16px system-ui;background:#f6f6f6;color:#404040;margin:0;padding:32px}main{max-width:580px;margin:4vh auto;background:white;padding:32px;border-radius:12px}h1{color:#262626}label{display:block;margin:20px 0}input,button{font:inherit;box-sizing:border-box;padding:12px;width:100%;border-radius:6px;border:1px solid #aaa}button{background:#007c93;color:white;cursor:pointer;margin-top:12px}small{display:block;line-height:1.6}#error{color:#c8102e}a{color:#007c93}.roles{display:grid;grid-template-columns:1fr 1fr;gap:12px}</style></head><body><main><h1>DeliverFlow demo</h1><p>Separate test workspace. Changes here do not affect live business records.</p>${content}</main></body></html>`;
}

export function createDemoApp({db,recipients,expiresAt,distPath,now=Date.now,driverApp=false}) {
  if(!/search_path=df_demo_\d+_[a-f0-9]{8}(?:\s|$)/.test(db.options?.options??'')) throw new Error('An isolated df_demo schema is required');
  const allowed=new Map(recipients.map(r=>[r.email.toLowerCase(),{...r,keyHash:digest(r.key)}]));
  const sessions=new Map(),failures=new Map(),driverLinks=new Map();
  const app=express();app.disable('x-powered-by');
  app.use((req,res,next)=>{
    res.set({'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY'});
    res.locals.nonce=randomBytes(18).toString('base64');
    res.set('Content-Security-Policy',`default-src 'self'; script-src 'self' 'nonce-${res.locals.nonce}'; style-src 'self' 'nonce-${res.locals.nonce}'; img-src 'self' data: blob:; media-src 'self' blob:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`);
    if(now()>=+expiresAt) return res.status(410).json({error:'This demo has expired. Contact the project team.'});
    next();
  });
  app.use(express.json({limit:'64kb'}));
  function current(req) {
    const cookie=/(?:^|;\s*)df_demo=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie??'');
    const session=cookie ? sessions.get(hashToken(cookie[1])) : null;
    return session && session.expires>now() ? session : null;
  }
  function sameOrigin(req,res,next) {
    const origin=req.headers.origin;
    try {
      const parsed=origin?new URL(origin):null;
      if(!parsed || !['http:','https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.host!==req.headers.host) {
        return res.status(403).json({error:'Same-origin browser request required'});
      }
    }
    catch {return res.status(403).json({error:'Invalid origin'});}
    next();
  }
  app.get('/demo', (req,res)=>{
    const session=current(req),nonce=res.locals.nonce;
    const content=session ? `<p>Signed in as ${escape(session.email)}. Choose a role to test:</p><div class="roles">${demoRoles.map(role=>`<button type="button" data-role="${role}">${role}</button>`).join('')}</div><p id="error" role="alert"></p><small>${driverApp?'DRIVER opens the driver app with Today, Upcoming and History.':'DRIVER opens an assigned synthetic delivery for POD testing.'} Completed attempts remain in history.<br>Demo rates and capacities are synthetic. Access ends ${escape(expiresAt.toISOString())}.</small><button id="logout" type="button">End demo session</button><script nonce="${nonce}">const csrf=${JSON.stringify(session.csrf)};for(const button of document.querySelectorAll('[data-role]'))button.onclick=async()=>{button.disabled=true;try{const response=await fetch('/demo/role',{method:'POST',headers:{'Content-Type':'application/json','X-Demo-CSRF':csrf},body:JSON.stringify({role:button.dataset.role})});const data=await response.json();if(!response.ok)throw Error(data.error);location.assign(data.redirect||'/?demo=1')}catch(error){document.getElementById('error').textContent=error.message;button.disabled=false}};document.getElementById('logout').onclick=async()=>{await fetch('/demo/logout',{method:'POST',headers:{'X-Demo-CSRF':csrf}});location.assign('/demo')};</script>` :
      `<p>Use one of the shared demo usernames and its password.</p><form id="login"><label>Username (email)<input name="email" type="email" autocomplete="username" required></label><label>Demo password<input name="key" type="password" autocomplete="off" required></label><button>Open demo roles</button><p id="error" role="alert"></p></form><small>No email verification code is needed. Keep the demo password private.</small><script nonce="${nonce}">document.getElementById('login').onsubmit=async event=>{event.preventDefault();const form=event.currentTarget;const button=form.querySelector('button');button.disabled=true;try{const response=await fetch('/demo/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(Object.fromEntries(new FormData(form)))});const data=await response.json();if(!response.ok)throw Error(data.error);location.assign('/demo')}catch(error){document.getElementById('error').textContent=error.message;button.disabled=false}};</script>`;
    res.type('html').send(page(content,nonce));
  });
  app.post('/demo/login',sameOrigin,(req,res)=>{
    const currentNow=now(),ip=req.socket.remoteAddress??'unknown',attempt=failures.get(ip);
    if(attempt && attempt.until>currentNow && attempt.count>=20) return res.status(429).json({error:'Too many attempts. Try again in 10 minutes.'});
    const body=req.body && typeof req.body==='object' && !Array.isArray(req.body) ? req.body : null;
    const keyValidType=typeof body?.key==='string' && body.key.length>0 && body.key.length<=256;
    const recipient=typeof body?.email==='string' ? allowed.get(body.email.trim().toLowerCase()) : null;
    const valid=timingSafeEqual(digest(keyValidType?body.key:''),recipient?.keyHash??digest('invalid')) && keyValidType;
    if(!recipient || !valid || !body || Object.keys(body).some(k=>!['email','key'].includes(k))) {
      for(const [k,entry] of failures) if(entry.until<=currentNow) failures.delete(k);
      while(failures.size>=2048) failures.delete(failures.keys().next().value);
      failures.set(ip,{count:attempt && attempt.until>currentNow?attempt.count+1:1,until:currentNow+600000});
      return res.status(401).json({error:'Invalid demo email or password'});
    }
    failures.delete(ip);
    for(const [key,session] of sessions) if(session.expires<=now()) sessions.delete(key);
    if(sessions.size>=100) return res.status(429).json({error:'Demo session limit reached'});
    const secret=randomBytes(32).toString('hex');
    sessions.set(hashToken(secret),{email:recipient.email,users:recipient.users,csrf:randomBytes(24).toString('hex'),expires:Math.min(now()+8*3600000,+expiresAt),tokens:[]});
    const secure=req.headers['x-forwarded-proto']==='https';
    res.cookie('df_demo',secret,{httpOnly:true,secure,sameSite:'strict',path:'/',maxAge:Math.min(8*3600000,+expiresAt-now())});
    res.json({ok:true});
  });
  function requireSession(req,res,next) {
    const session=current(req);if(!session) return res.status(401).json({error:'Sign in to the demo first'});
    req.demo=session;next();
  }
  function csrf(req,res,next) {
    if(req.headers['x-demo-csrf']!==req.demo.csrf) return res.status(403).json({error:'Invalid demo session request'});next();
  }
  app.post('/demo/role',sameOrigin,requireSession,csrf,async(req,res)=>{
    if(!req.body || Object.keys(req.body).some(k=>k!=='role') || !demoRoles.includes(req.body.role)) return res.status(400).json({error:'Choose a demo role'});
    if(req.demo.tokens.length>=100) return res.status(429).json({error:'Demo role-switch limit reached; sign in again'});
    const userId=req.demo.users[req.body.role];
    const token=randomBytes(32).toString('hex'),expires=new Date(Math.min(now()+2*3600000,+expiresAt));
    const user=(await db.query('SELECT id,full_name,email,role FROM app_users WHERE id=$1 AND is_active=TRUE',[userId])).rows[0];
    if(!user) return res.status(403).json({error:'Demo account is disabled'});
    if(req.demo.token) await db.query('UPDATE api_access_tokens SET revoked_at=NOW() WHERE token_hash=$1',[hashToken(req.demo.token)]);
    await db.query('INSERT INTO api_access_tokens(user_id,token_hash,expires_at) VALUES($1,$2,$3)',[user.id,hashToken(token),expires]);
    req.demo.token=token;req.demo.user=user;req.demo.tokens.push(hashToken(token));
    const redirect=req.body.role==='DRIVER' ? await (driverApp?demoDriverAppLink:demoDriverLink)(db,req.demo.users,expiresAt,driverLinks,now()) : '/?demo=1';
    if(driverApp && req.body.role==='DRIVER'){req.demo.driverLogins??=[];req.demo.driverLogins.push(hashToken(redirect.split('/').at(-1)));}
    res.json({ok:true,redirect});
  });
  app.get('/demo/context',requireSession,(req,res)=>{
    if(!req.demo.token) return res.status(401).json({error:'Choose a demo role first'});
    res.json({token:req.demo.token,user:req.demo.user,demo:true,csrf:req.demo.csrf});
  });
  app.post('/demo/logout',sameOrigin,requireSession,csrf,async(req,res)=>{
    if(req.demo.tokens.length) await db.query('UPDATE api_access_tokens SET revoked_at=NOW() WHERE token_hash=ANY($1::text[])',[req.demo.tokens]);
    if(req.demo.driverLogins?.length){
      await db.query('UPDATE driver_sessions SET revoked_at=NOW() WHERE revoked_at IS NULL AND login_link_id IN (SELECT id FROM driver_login_links WHERE token_hash=ANY($1::text[]))',[req.demo.driverLogins]);
      await db.query('UPDATE driver_login_links SET revoked_at=NOW() WHERE used_at IS NULL AND revoked_at IS NULL AND token_hash=ANY($1::text[])',[req.demo.driverLogins]);
    }
    await logout(db,readSessionCookie(req));clearSessionCookie(res,req);
    req.demo.expires=0;res.clearCookie('df_demo',{path:'/'});res.json({ok:true});
  });
  // No main-app health, development health, fixture or provisioning endpoints exposed.
  app.use('/pod',podPageRouter(db,{demo:true}));
  app.use('/api',apiRouter(db));
  app.get('/',(req,res)=>current(req) && req.query.demo==='1' ? res.sendFile(join(distPath,'index.html')) : res.redirect('/demo'));
  app.use(express.static(distPath,{index:false,dotfiles:'deny'}));
  app.use((req,res)=>res.status(404).json({error:'Endpoint not found'}));
  app.use((error,req,res,next)=>{if(res.headersSent)return next(error);const status=error.status??(['23503','23514','22P02'].includes(error.code)?400:500);res.status(status).json({error:status>=500?'Demo operation failed':error.message});});
  return app;
}
