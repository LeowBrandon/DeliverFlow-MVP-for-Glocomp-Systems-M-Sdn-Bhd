// Call only within the transaction that records the event. Keys distinguish
// approval cycles, cost submissions and individual failed delivery attempts.
export async function notifyStatus(db,recipients,requestId,eventKey,eventType,order,details) {
  const unique=[...new Set(recipients.map(String))];
  if(!unique.length)return;
  await db.query(`INSERT INTO request_status_notifications
    (recipient_id,delivery_request_id,event_key,event_type,order_snapshot,details)
    SELECT user_id,$2,$3,$4,$5,$6 FROM unnest($1::bigint[]) AS recipient(user_id)
    ON CONFLICT(recipient_id,event_key) DO NOTHING`,
  [unique,requestId,eventKey,eventType,JSON.stringify(order),JSON.stringify(details)]);
}

export function orderReferences(request,batch=null) {
  return {request_id:request.id,request_number:'DF-'+String(request.id).padStart(4,'0'),
    so_number:request.so_number,po_number:request.po_number??request.po_numbers?.[0]??null,
    po_numbers:request.po_numbers??[],
    ...(batch?{batch_id:batch.id,batch_number:batch.batch_number,do_number:batch.do_number}:{})};
}

export async function notifyCostDecision(db,cost,actorName,decision,remarks,kind) {
  const scope=cost.scope_snapshot;
  const recipient=(await db.query("SELECT id FROM app_users WHERE id=$1 AND is_active AND role='LOGISTICS'",[cost.created_by])).rows[0];
  if(!recipient)return;
  await notifyStatus(db,[recipient.id],cost.delivery_request_id,`${kind}-decision:${cost.id}`,
    decision==='APPROVED'?'COST_APPROVED':'COST_REJECTED',orderReferences(scope.request,scope.batch),{
      cost_id:cost.id,cost_kind:kind,amount_rm:cost.amount_rm,decided_by:actorName,remarks,
      message:decision==='APPROVED'?'Cost approved. Review availability and confirm the booking.':'Cost rejected. Review the reason and submit a revised cost.',
    });
}
