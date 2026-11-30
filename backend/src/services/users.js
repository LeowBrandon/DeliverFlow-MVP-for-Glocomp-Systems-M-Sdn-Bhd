import {revokeDriverAccess} from './driverLogin.js';
import {check} from '../errors.js';
import {bodyObject,driverPhone,id,text} from '../validation.js';
import {CONFIG_LOCK,transaction} from './deliveries.js';
import {SCHEDULING_LOCK} from './trips.js';
import {audit} from './configuration.js';
import {driverContactStore,readDriverPhone,saveDriverPhone} from './driverContacts.js';
import {resourceBooking} from './resources.js';

export const USER_ROLES=['SALES','PROCUREMENT','PRODUCT','LOGISTICS','MANAGEMENT','ADMIN','DRIVER'];
const fields=['full_name','email','role','is_active','phone_number'];
export const userSnapshot=user=>Object.fromEntries(fields.map(key=>[key,user[key] ?? null]));
function requireAdmin(actor) { check(actor.role==='ADMIN',403,'Only Admin can manage user access'); }
function profile(body) {
  const email=text(body.email,'Email',255).toLowerCase();
  check(/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email),400,'Enter a valid email address');
  return {full_name:text(body.full_name,'Full name',150),email,phone_number:body.phone_number==null || body.phone_number==='' ? null : driverPhone(body.phone_number)};
}
function role(value) { check(USER_ROLES.includes(value),400,'Choose a valid role'); return value; }
async function lock(db,actor) {
  await db.query('SELECT pg_advisory_xact_lock($1)',[CONFIG_LOCK]);
  await db.query('SELECT pg_advisory_xact_lock($1)',[SCHEDULING_LOCK]);
  // Recheck after waiting: the requesting Admin may have been demoted meanwhile.
  const current=(await db.query('SELECT role,is_active FROM app_users WHERE id=$1 FOR SHARE',[actor.id])).rows[0];
  check(current?.role==='ADMIN' && current.is_active,403,'Active Admin access is required');
}
async function currentUser(db,userId) {
  const user=(await db.query('SELECT id,full_name,email,role,is_active,staff_phone_e164,created_at FROM app_users WHERE id=$1 FOR UPDATE',[userId])).rows[0];
  check(user,404,'User not found');
  const {staff_phone_e164,...visible}=user;
  return {...visible,phone_number:user.role==='DRIVER' ? await readDriverPhone(db,userId) : staff_phone_e164};
}
function expected(before,value) {
  bodyObject(value,fields);
  check(fields.every(key=>Object.hasOwn(value,key)),400,'Previous user details are required');
  check(JSON.stringify(userSnapshot(before))===JSON.stringify(userSnapshot(value)),409,'This user changed since you opened the page. Refresh before saving');
}
async function uniqueEmail(db,email,userId=null) {
  check(!(await db.query('SELECT 1 FROM app_users WHERE lower(email)=$1 AND ($2::bigint IS NULL OR id<>$2)',[email,userId])).rowCount,409,'An account already uses this email address');
}
async function protectAdmin(db,before,newRole,isActive) {
  if(before.role==='ADMIN' && before.is_active && (newRole!=='ADMIN' || !isActive)) {
    check((await db.query("SELECT 1 FROM app_users WHERE role='ADMIN' AND is_active=TRUE AND id<>$1 LIMIT 1",[before.id])).rowCount,409,'The last active Admin cannot be deactivated or assigned another role');
  }
}
async function protectDriver(db,before,newRole,isActive) {
  if(before.role==='DRIVER' && (newRole!=='DRIVER' || !isActive)) {
    const reserved=await resourceBooking(db,'driver',before.id);
    check(!reserved,409,`Reassign this driver's active bookings first: ${reserved}`);
  }
}

export async function listUsers(db,actor,after='0') {
  requireAdmin(actor);
  if(after!=='0') id(after);
  const store=await driverContactStore(db);
  return (await db.query(`SELECT u.id,u.full_name,u.email,u.role,u.is_active,u.created_at,
    CASE WHEN u.role='DRIVER' THEN c.${store.phone} ELSE u.staff_phone_e164 END AS phone_number
    FROM app_users u LEFT JOIN ${store.table} c ON c.${store.driver}=u.id
    WHERE u.id>$1 ORDER BY u.id LIMIT 100`,[after])).rows;
}

export async function createUser(pool,actor,body) {
  requireAdmin(actor);
  bodyObject(body,['full_name','email','role','phone_number']);
  const input={...profile(body),role:role(body.role)};
  check(input.role!=='DRIVER' || input.phone_number,400,'A driver phone number is required');
  return transaction(pool,async db=>{
    await lock(db,actor);
    await uniqueEmail(db,input.email);
    const user=(await db.query(`INSERT INTO app_users(full_name,email,role,staff_phone_e164)
      VALUES($1,$2,$3,$4) RETURNING id,full_name,email,role,is_active,created_at`,[input.full_name,input.email,input.role,input.role==='DRIVER'?null:input.phone_number])).rows[0];
    if(input.role==='DRIVER') await saveDriverPhone(db,user.id,input.phone_number,actor.id);
    const saved={...user,phone_number:input.phone_number};
    await audit(db,actor,'user',user.id,null,{...saved,action:'CREATED'});
    return saved;
  });
}

export async function changeUser(pool,actor,userId,kind,body) {
  requireAdmin(actor);
  check(['profile','role','status'].includes(kind),400,'Unknown user action');
  bodyObject(body,kind==='profile'?['full_name','email','phone_number','expected']:kind==='role'?['role','reason','expected']:['is_active','reason','expected']);
  const input=kind==='profile'?profile(body):kind==='role'?{role:role(body.role)}:{is_active:body.is_active};
  if(kind==='status') check(typeof input.is_active==='boolean',400,'is_active must be boolean');
  const reason=kind==='profile'?null:text(body.reason,'Reason',1000);
  return transaction(pool,async db=>{
    await lock(db,actor);
    const before=await currentUser(db,userId);
    expected(before,body.expected);
    const saved={...before,...input};
    check(saved.role!=='DRIVER' || kind==='status' || saved.phone_number,400,'A driver phone number is required before assigning the Driver role');
    await protectAdmin(db,before,saved.role,saved.is_active);
    await protectDriver(db,before,saved.role,saved.is_active);
    if(kind==='profile') await uniqueEmail(db,saved.email,userId);
    if(kind==='role') check(before.role!==saved.role,409,'User already has this role');
    if(kind==='status') check(before.is_active!==saved.is_active,409,'User already has this status');
    await db.query('UPDATE app_users SET full_name=$2,email=$3,role=$4,is_active=$5,staff_phone_e164=$6 WHERE id=$1',
      [userId,saved.full_name,saved.email,saved.role,saved.is_active,saved.role==='DRIVER'?null:saved.phone_number]);
    if(saved.role==='DRIVER' && saved.phone_number) await saveDriverPhone(db,userId,saved.phone_number,actor.id);
    if(before.role!==saved.role || !saved.is_active) await db.query('UPDATE api_access_tokens SET revoked_at=NOW() WHERE user_id=$1 AND revoked_at IS NULL',[userId]);
    if(before.role!==saved.role || !saved.is_active || (before.role==='DRIVER' && before.phone_number!==saved.phone_number)) await revokeDriverAccess(db,userId,actor.id);
    await audit(db,actor,'user',userId,before,{...saved,action:kind.toUpperCase(),...(reason?{reason}:{})});
    return saved;
  });
}

export async function userHistory(db,actor,userId) {
  requireAdmin(actor);
  check((await db.query('SELECT 1 FROM app_users WHERE id=$1',[userId])).rowCount,404,'User not found');
  return (await db.query(`SELECT a.id,a.actor_id,u.full_name AS actor_name,a.before_value,a.after_value,a.created_at
    FROM configuration_audit_records a JOIN app_users u ON u.id=a.actor_id
    WHERE a.entity_type IN ('user','driver') AND a.entity_id=$1 ORDER BY a.id DESC LIMIT 100`,[userId])).rows;
}
