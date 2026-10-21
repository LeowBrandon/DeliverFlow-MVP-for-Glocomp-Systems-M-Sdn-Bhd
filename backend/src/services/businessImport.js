import { check } from '../errors.js';
import { bodyObject, driverPhone, text } from '../validation.js';
import { transaction, CONFIG_LOCK } from './deliveries.js';
import { SCHEDULING_LOCK } from './trips.js';
import { audit } from './configuration.js';

// Input is a private, locally extracted file; never bundle real contact details in source.
export async function importBusinessResources(pool,actor,source) {
  check(['MANAGEMENT','ADMIN'].includes(actor.role),403,'Management/Admin required');
  bodyObject(source,['drivers','vehicles']);
  check(Array.isArray(source.drivers) && source.drivers.length<=100 && Array.isArray(source.vehicles) && source.vehicles.length<=100,400,'Invalid resource import');
  const drivers=source.drivers.map(d=>{
    bodyObject(d,['full_name','preferred_name','email','phone_number']);
    const email=text(d.email,'email',255).toLowerCase();
    check(/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email),400,'Invalid driver email');
    return {full_name:text(d.full_name,'full_name',150),preferred_name:text(d.preferred_name,'preferred_name',100),email,phone_number:driverPhone(d.phone_number)};
  });
  const vehicles=source.vehicles.map(v=>{
    bodyObject(v,['plate_number','description']);
    return {plate_number:text(v.plate_number,'plate_number',30).replace(/\s+/g,'').toUpperCase(),description:text(v.description,'description',100)};
  });
  return transaction(pool,async db=>{
    await db.query('SELECT pg_advisory_xact_lock($1)',[CONFIG_LOCK]);
    await db.query('SELECT pg_advisory_xact_lock($1)',[SCHEDULING_LOCK]);
    const report={drivers_added:0,drivers_unchanged:0,vehicles_added:0,vehicles_review_required:[],conflicts:[]};
    // Supports the separately prepared 012 phone consolidation without a second live store.
    const canonical=(await db.query("SELECT 1 FROM information_schema.columns WHERE table_schema=current_schema() AND table_name='driver_contacts' AND column_name='phone_e164'")).rowCount>0;
    for(const d of drivers) {
      const existing=(await db.query('SELECT * FROM app_users WHERE lower(email)=$1 FOR UPDATE',[d.email])).rows[0];
      if(existing) {
        const contact=canonical ? (await db.query('SELECT phone_e164 AS phone FROM driver_contacts WHERE driver_id=$1',[existing.id])).rows[0] : (await db.query('SELECT phone_number AS phone FROM driver_contact_details WHERE driver_user_id=$1',[existing.id])).rows[0];
        if(existing.role!=='DRIVER' || existing.full_name!==d.full_name || existing.preferred_name!==d.preferred_name || contact?.phone!==d.phone_number) report.conflicts.push({kind:'driver',id:existing.id,reason:'Existing identity/contact differs; preserved for review'});
        else report.drivers_unchanged++;
        continue;
      }
      const saved=(await db.query("INSERT INTO app_users(full_name,preferred_name,email,role) VALUES($1,$2,$3,'DRIVER') RETURNING *",[d.full_name,d.preferred_name,d.email])).rows[0];
      if(canonical) await db.query('INSERT INTO driver_contacts(driver_id,phone_e164,updated_by) VALUES($1,$2,$3)',[saved.id,d.phone_number,actor.id]);
      else await db.query('INSERT INTO driver_contact_details(driver_user_id,phone_number,updated_by) VALUES($1,$2,$3)',[saved.id,d.phone_number,actor.id]);
      await audit(db,actor,'driver',saved.id,null,{...saved,phone_number:d.phone_number,source:'Glocomp workbook'});
      report.drivers_added++;
    }
    for(const v of vehicles) {
      const matches=(await db.query("SELECT * FROM vehicles WHERE upper(regexp_replace(plate_number,'\\s','','g'))=$1 FOR UPDATE",[v.plate_number])).rows;
      if(matches.length>1) {report.conflicts.push({kind:'vehicle',reason:'Multiple records match normalized plate; preserved'});continue;}
      const before=matches[0];
      const saved=before?.source_vehicle_description===v.description ? before : before ? (await db.query('UPDATE vehicles SET capacity_confirmed=FALSE,source_vehicle_description=$2 WHERE id=$1 RETURNING *',[before.id,v.description])).rows[0] :
        (await db.query('INSERT INTO vehicles(plate_number,vehicle_type,max_load_kg,capacity_confirmed,source_vehicle_description) VALUES($1,$2,NULL,FALSE,$3) RETURNING *',[v.plate_number,v.description.toUpperCase(),v.description])).rows[0];
      if(!before) report.vehicles_added++;
      if(!saved.capacity_confirmed) report.vehicles_review_required.push({id:saved.id,plate_number:saved.plate_number,description:v.description});
      if(!before || before.source_vehicle_description!==v.description) await audit(db,actor,'vehicle',saved.id,before??null,{...saved,source:'Glocomp workbook',note:'Load capacity unconfirmed; previous numeric value retained if present'});
    }
    return report;
  });
}
