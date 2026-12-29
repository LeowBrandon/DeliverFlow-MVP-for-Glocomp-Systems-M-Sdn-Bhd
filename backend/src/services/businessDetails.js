import { check } from '../errors.js';
import { authorizeActor } from '../auth.js';
import { bodyObject,text } from '../validation.js';
import { transaction,CONFIG_LOCK } from './deliveries.js';
import { audit } from './configuration.js';
import {randomBytes} from 'node:crypto';
import {outsourcingReasons} from './outsourcingReport.js';

export async function businessDetails(db,all=false) {
  const regions=(await db.query('SELECT * FROM delivery_regions WHERE ($1 OR is_active=TRUE) ORDER BY name',[all])).rows;
  const services=(await db.query('SELECT * FROM transport_services WHERE ($1 OR is_active=TRUE) ORDER BY category,provider_name',[all])).rows;
  const localities=(await db.query(`SELECT l.id,l.name,l.destination_region FROM delivery_localities l
    LEFT JOIN delivery_regions r ON r.name=l.destination_region
    WHERE $1 OR r.is_active=TRUE ORDER BY l.destination_region NULLS LAST,l.name`,[all])).rows;
  return {regions,services,localities,outsourcing_reason_categories:Object.entries(outsourcingReasons).map(([code,name])=>({code,name})),package_units:[{code:'BX',name:'Box'},{code:'PL',name:'Pallet'},{code:'CTN',name:'Carton'}]};
}

// Called inside the submission transaction only; failed requests teach nothing.
export async function rememberLocality(db,actor,input) {
  if(!input.destination_region || !input.delivery_locality)return;
  const row=(await db.query(`INSERT INTO delivery_localities(name,destination_region)
    VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING *`,[input.delivery_locality,input.destination_region])).rows[0];
  if(row)await audit(db,actor,'business_localities',String(row.id),null,{...row,source:'request_submission'});
}

export async function saveLocality(pool,actor,localityId,body) {
  check(['MANAGEMENT','ADMIN'].includes(actor.role),403,'Management/Admin required');
  bodyObject(body,['name','destination_region']);
  const name=text(body.name,'name',100),region=text(body.destination_region,'destination_region',100);
  return transaction(pool,async db=>{
    await db.query('SELECT pg_advisory_xact_lock($1)',[CONFIG_LOCK]);
    await authorizeActor(db,actor,['MANAGEMENT','ADMIN'],'Management/Admin required');
    check((await db.query('SELECT 1 FROM delivery_regions WHERE name=$1',[region])).rowCount,422,'Choose a destination region');
    const before=localityId ? (await db.query('SELECT * FROM delivery_localities WHERE id=$1 FOR UPDATE',[localityId])).rows[0] : null;
    check(!localityId || before,404,'Locality suggestion not found');
    check(!(await db.query(`SELECT 1 FROM delivery_localities WHERE destination_region=$1
      AND lower(btrim(name))=lower($2) AND ($3::bigint IS NULL OR id<>$3)`,[region,name,localityId])).rowCount,409,'This area already exists in the selected region');
    const row=localityId ? (await db.query('UPDATE delivery_localities SET name=$2,destination_region=$3 WHERE id=$1 RETURNING *',[localityId,name,region])).rows[0] :
      (await db.query('INSERT INTO delivery_localities(name,destination_region) VALUES($1,$2) RETURNING *',[name,region])).rows[0];
    await audit(db,actor,'business_localities',String(row.id),before,row);
    return row;
  });
}

export async function deleteLocality(pool,actor,localityId) {
  check(['MANAGEMENT','ADMIN'].includes(actor.role),403,'Management/Admin required');
  return transaction(pool,async db=>{
    await db.query('SELECT pg_advisory_xact_lock($1)',[CONFIG_LOCK]);
    await authorizeActor(db,actor,['MANAGEMENT','ADMIN'],'Management/Admin required');
    const before=(await db.query('DELETE FROM delivery_localities WHERE id=$1 RETURNING *',[localityId])).rows[0];
    check(before,404,'Locality suggestion not found');
    await audit(db,actor,'business_localities',String(before.id),before,null);
    return {deleted:true,id:before.id};
  });
}

export async function saveBusinessDetail(pool,actor,kind,key,body) {
  check(['MANAGEMENT','ADMIN'].includes(actor.role),403,'Management/Admin required');
  check(['regions','services'].includes(kind),400,'Unknown business-detail kind');
  const region=kind==='regions';
  bodyObject(body,region ? ['name','delivery_zone','is_active','requires_country'] : ['provider_name','company_name','category','is_active']);
  check(typeof body.is_active==='boolean',400,'is_active must be boolean');
  if(region && body.requires_country!==undefined)check(typeof body.requires_country==='boolean',400,'requires_country must be boolean');
  const input=region ? {delivery_zone:text(body.delivery_zone,'delivery_zone',100),is_active:body.is_active} : {provider_name:text(body.provider_name,'provider_name',150),company_name:text(body.company_name,'company_name',200,false),category:text(body.category,'category',100),is_active:body.is_active};
  const table=region?'delivery_regions':'transport_services',column=region?'name':'code';
  return transaction(pool,async db=>{
    await db.query('SELECT pg_advisory_xact_lock($1)',[CONFIG_LOCK]);
    await authorizeActor(db,actor,['MANAGEMENT','ADMIN'],'Management/Admin required');
    const before=key ? (await db.query(`SELECT * FROM ${table} WHERE ${column}=$1 FOR UPDATE`,[key])).rows[0] : null;
    check(!key || before,404,'Business detail not found');
    if(region) {
      input.name=body.name===undefined && before ? before.name : text(body.name,'name',100);
      input.requires_country=body.requires_country ?? before?.requires_country ?? (input.name.toLowerCase()==='international');
      check(!(await db.query('SELECT 1 FROM delivery_regions WHERE lower(btrim(name))=lower($1) AND ($2::text IS NULL OR name<>$2)',[input.name,key])).rowCount,409,'A region with this name already exists');
      // Match an existing spelling, while still allowing a genuinely new Zone.
      const zone=(await db.query('SELECT delivery_zone FROM delivery_regions WHERE lower(btrim(delivery_zone))=lower($1) ORDER BY name LIMIT 1',[input.delivery_zone])).rows[0];
      if(zone)input.delivery_zone=zone.delivery_zone;
    } else {
      const category=(await db.query('SELECT category FROM transport_services WHERE lower(btrim(category))=lower($1) ORDER BY code LIMIT 1',[input.category])).rows[0];
      if(category)input.category=category.category;
      check(!(await db.query(`SELECT 1 FROM transport_services WHERE lower(btrim(category))=lower($1)
        AND lower(btrim(provider_name))=lower($2) AND ($3::text IS NULL OR code<>$3)`,[input.category,input.provider_name,key])).rowCount,409,'This provider already exists in the selected service category');
    }
    const keys=Object.keys(input);
    const after=key ? (await db.query(`UPDATE ${table} SET ${keys.map((k,i)=>`${k}=$${i+2}`).join(',')} WHERE ${column}=$1 RETURNING *`,[key,...Object.values(input)])).rows[0] :
      region ? (await db.query(`INSERT INTO delivery_regions(${keys.join(',')}) VALUES(${keys.map((_,i)=>'$'+(i+1)).join(',')}) RETURNING *`,Object.values(input))).rows[0] :
        (await db.query(`INSERT INTO transport_services(code,${keys.join(',')}) VALUES($1,${keys.map((_,i)=>'$'+(i+2)).join(',')}) RETURNING *`,['CUSTOM_'+randomBytes(8).toString('hex'),...Object.values(input)])).rows[0];
    await audit(db,actor,`business_${kind}`,before?.[column] ?? after[column],before,after);
    return after;
  });
}

export async function resolveBusinessDetails(db,input) {
  if(input.destination_region) {
    const region=(await db.query('SELECT * FROM delivery_regions WHERE name=$1 AND is_active=TRUE',[input.destination_region])).rows[0];
    check(region,422,'Choose an active destination region');
    // The zone comes from the client's region mapping, not a submitted free-text override.
    input.delivery_zone=region.delivery_zone;
    check(!region.requires_country || input.destination_country,422,'Enter the destination country for international delivery');
  }
  input.transport_service_snapshot=null;
  if(input.transport_service_code) {
    const service=(await db.query('SELECT * FROM transport_services WHERE code=$1 AND is_active=TRUE',[input.transport_service_code])).rows[0];
    check(service,422,'Choose an active transport option');
    input.transport_service_snapshot=service;
  }
  return input;
}
