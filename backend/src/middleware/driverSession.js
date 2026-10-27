import {check} from '../errors.js';
import {readSession} from '../services/driverLogin.js';
export const SESSION_COOKIE='driver_session';
export function readSessionCookie(req) {
  for(const part of (req.headers.cookie??'').split(';')) {
    const [name,...value]=part.trim().split('=');
    if(name===SESSION_COOKIE){try{return decodeURIComponent(value.join('='));}catch{return null;}}
  }
  return null;
}
function cookie(res,value,seconds,req) {
  const secure=process.env.NODE_ENV==='production'||req?.secure||process.env.PUBLIC_BASE_URL?.startsWith('https://');
  res.append('Set-Cookie',`${SESSION_COOKIE}=${value}; Path=/api/driver; HttpOnly; SameSite=Strict; Max-Age=${seconds}${secure?'; Secure':''}`);
}
export const setSessionCookie=(res,token,seconds,req)=>cookie(res,encodeURIComponent(token),seconds,req);
export const clearSessionCookie=(res,req)=>cookie(res,'',0,req);
export function requireSameOrigin(req,res,next) {
  try {
    const expected=process.env.PUBLIC_BASE_URL?new URL(process.env.PUBLIC_BASE_URL).origin:`${req.protocol}://${req.get('host')}`;
    check(req.headers.origin===expected&&req.headers['x-requested-with']==='driver-app',403,'Cross-site request rejected');
    next();
  }catch(error){next(error);}
}
export function driverSession(pool,{legacyBearer=false}={}) {
  return async(req,res,next)=>{
    if(legacyBearer&&req.headers.authorization&&!readSessionCookie(req))return next('route');
    try {
      const session=await readSession(pool,readSessionCookie(req));
      check(session,401,'Your session has ended. Please ask Logistics for a new login link');
      req.driver=session;next();
    }catch(error){next(error);}
  };
}
