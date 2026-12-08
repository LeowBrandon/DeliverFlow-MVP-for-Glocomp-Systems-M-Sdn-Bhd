import {isDeepStrictEqual} from 'node:util';

// Explicitly exclude internal policies, costs, approval snapshots and secrets.
const fields={
  so_number:'SO Number',po_numbers:'Glocomp Purchase Order No.',customer_name:'Customer',
  delivery_address:'Delivery address',customer_contact_name:'Contact name',customer_contact_phone:'Contact phone',
  requested_date:'Requested date',preferred_run:'Departure',delivery_zone:'Delivery zone',
  shipment_size:'Shipment size',shipment_weight_kg:'Estimated shipment weight (kg)',
  requested_vehicle_type:'Vehicle requirement',requirements:'Instructions',project_details:'Project / event site details',
  destination_region:'Destination region',destination_country:'Destination country',delivery_locality:'Destination locality',
  transport_service_code:'Transport service',priority:'Priority',urgency:'Urgency',packages:'Packaging'
  ,delivery_batches:'Delivery batches / DO / schedule',delivery_arrangements:'Delivery arrangement update'
};
// pg DATE values are parsed at local midnight; preserve the calendar date.
const normalize=value=>value instanceof Date?`${value.getFullYear()}-${String(value.getMonth()+1).padStart(2,'0')}-${String(value.getDate()).padStart(2,'0')}`:value??null;

// Called inside the mutation transaction, never as a best-effort background send.
export async function notifyRequestAmendment(db,actor,before,after,type,reason) {
  if(!['LOGISTICS','MANAGEMENT','ADMIN'].includes(actor.role)) return;
  const allowed=type==='PACKAGING'?['packages']:type==='PRIORITY'?['priority','urgency']:Object.keys(fields);
  const changes=allowed.flatMap(field=>{
    const oldValue=normalize(before[field]),newValue=normalize(after[field]);
    return isDeepStrictEqual(oldValue,newValue)?[]:[{field,label:fields[field],before:oldValue,after:newValue}];
  });
  if(!changes.length) return;
  const name=(await db.query('SELECT full_name FROM app_users WHERE id=$1',[actor.id])).rows[0].full_name;
  const order={request_id:before.id,request_number:'DF-'+String(before.id).padStart(4,'0'),so_number:after.so_number,po_number:after.po_number,po_numbers:after.po_numbers};
  await db.query(`INSERT INTO request_amendment_notifications
    (recipient_id,delivery_request_id,actor_id,actor_name,actor_role,amendment_type,reason,order_snapshot,changes)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [before.requested_by,before.id,actor.id,name,actor.role,type,reason,JSON.stringify(order),JSON.stringify(changes)]);
}
