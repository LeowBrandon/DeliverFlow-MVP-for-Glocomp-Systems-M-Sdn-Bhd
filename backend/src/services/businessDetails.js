import { check } from '../errors.js';
import { bodyObject,text } from '../validation.js';
import { transaction,CONFIG_LOCK } from './deliveries.js';
import { audit } from './configuration.js';

export async function businessDetails(db,all=false) {
  const regions=(await db.query('SELECT * FROM delivery_regions WHERE ($1 OR is_active=TRUE) ORDER BY name',[all])).rows;
  const services=(await db.query('SELECT * FROM transport_services WHERE ($1 OR is_active=TRUE) ORDER BY category,provider_name',[all])).rows;
  const localities=(await db.query('SELECT name FROM delivery_localities ORDER BY name')).rows;
  return {regions,services,localities,package_units:[{code:'BX',name:'Box'},{code:'PL',name:'Pallet'},{code:'CTN',name:'Carton'}]};
}

export async function saveBusinessDetail(pool,actor,kind,key,body) {
  check(['MANAGEMENT','ADMIN'].includes(actor.role),403,'Management/Admin required');
  check(['regions','services'].includes(kind),400,'Unknown business-detail kind');
  const region=kind==='regions';
  bodyObject(body,region ? ['delivery_zone','is_active'] : ['provider_name','company_name','category','is_active']);
  check(typeof body.is_active==='boolean',400,'is_active must be boolean');
  const input=region ? {delivery_zone:text(body.delivery_zone,'delivery_zone',100),is_active:body.is_active} : {provider_name:text(body.provider_name,'provider_name',150),company_name:text(body.company_name,'company_name',200,false),category:text(body.category,'category',100),is_active:body.is_active};
  const table=region?'delivery_regions':'transport_services',column=region?'name':'code';
  return transaction(pool,async db=>{
    await db.query('SELECT pg_advisory_xact_lock($1)',[CONFIG_LOCK]);
    const before=(await db.query(`SELECT * FROM ${table} WHERE ${column}=$1 FOR UPDATE`,[key])).rows[0];
    check(before,404,'Business detail not found');
    const keys=Object.keys(input);
    const after=(await db.query(`UPDATE ${table} SET ${keys.map((k,i)=>`${k}=$${i+2}`).join(',')} WHERE ${column}=$1 RETURNING *`,[key,...Object.values(input)])).rows[0];
    await audit(db,actor,`business_${kind}`,key,before,after);
    return after;
  });
}

export async function resolveBusinessDetails(db,input) {
  if(input.destination_region) {
    const region=(await db.query('SELECT * FROM delivery_regions WHERE name=$1 AND is_active=TRUE',[input.destination_region])).rows[0];
    check(region,422,'Choose an active destination region');
    // The zone comes from the client's region mapping, not a submitted free-text override.
    input.delivery_zone=region.delivery_zone;
    check(input.destination_region!=='International' || input.destination_country,422,'Enter the destination country for international delivery');
  }
  input.transport_service_snapshot=null;
  if(input.transport_service_code) {
    const service=(await db.query('SELECT * FROM transport_services WHERE code=$1 AND is_active=TRUE',[input.transport_service_code])).rows[0];
    check(service,422,'Choose an active transport option');
    input.transport_service_snapshot=service;
  }
  return input;
}
