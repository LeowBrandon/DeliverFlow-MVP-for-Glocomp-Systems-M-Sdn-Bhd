import { check, HttpError } from '../errors.js';
import { authorizeActor } from '../auth.js';
import { requestInput, scheduleInput, text, bodyObject, id, scalarId, packageInput } from '../validation.js';
import { enforcePolicies } from './rules.js';
import { selectApprovalWorkflow } from './approvalRuleEngine.js';
import { SCHEDULING_LOCK, resourceConflict } from './trips.js';
import { resolveBusinessDetails, rememberLocality } from './businessDetails.js';
import {notifyRequestAmendment} from './requestUpdates.js';
import {batchList,batchProgress,batchContext,batchRequest,notifyBatchSchedule} from './batches.js';
import {approvedProjectFleetCost} from './projectFleetCosts.js';
import {notifyStatus,orderReferences} from './statusNotifications.js';

export async function transaction(pool, work) {
  const db = await pool.connect();
  try { await db.query('BEGIN'); const result = await work(db); await db.query('COMMIT'); return result; }
  catch (error) { await db.query('ROLLBACK'); throw error; }
  finally { db.release(); }
}

// Lock shared by all submissions and exclusive for configuration writes.
// It prevents a request mixing old workflow steps with new policy/pricing values.
export const CONFIG_LOCK = 7512401;
export async function submit(pool, actor, body, requestId = null, reason = null, expectedInstance = null) {
  return transaction(pool,db=>submitInTransaction(db,actor,body,requestId,reason,expectedInstance));
}

// Reused by atomic imports; the caller owns the outer transaction.
export async function submitInTransaction(db, actor, body, requestId = null, reason = null, expectedInstance = null) {
  const input = requestInput(body);
    await db.query('SELECT pg_advisory_xact_lock_shared($1)', [CONFIG_LOCK]);
    await resolveBusinessDetails(db,input);
    let before, previous;
    if (requestId) {
      await db.query('SELECT pg_advisory_xact_lock($1)', [SCHEDULING_LOCK]);
      before = (await db.query('SELECT * FROM delivery_requests WHERE id=$1 FOR UPDATE', [requestId])).rows[0];
      check(before && canRead(actor,before), 404, 'Request not found');
      check(before.status !== 'CANCELLED', 409, 'Cancelled requests cannot be corrected');
      check(!(await db.query("SELECT 1 FROM delivery_batches WHERE delivery_request_id=$1 AND status='OPEN'",[requestId])).rowCount,409,'A batched request cannot change its shipment or approval requirements; preserve the delivery plan');
      check(!(await db.query("SELECT 1 FROM delivery_schedules WHERE delivery_request_id=$1 AND status<>'CANCELLED'",[requestId])).rowCount,409,'Request Management approval to release the planned booking before correcting this request');
      check(input.delivery_type === before.delivery_type,422,'Delivery type cannot be changed on a correction');
      previous = (await db.query('SELECT * FROM delivery_approval_instances WHERE delivery_request_id=$1 AND superseded_at IS NULL',[requestId])).rows[0];
      check(String(previous?.id)===expectedInstance,409,'This request changed since you opened it. Refresh before correcting it');
      if(!Object.hasOwn(body,'po_numbers')&&before.po_numbers.length>1) {
        check(input.po_number===before.po_number,409,'Use the multi-PO form to change these purchase orders');
        input.po_numbers=before.po_numbers;
      }
    }
    // Request corrections must preserve Logistics' packaging, including legacy rows.
    input.packages = before?.packages ?? [];
    input.priority=before?.priority ?? 'NORMAL';input.urgency=before?.urgency ?? 'NORMAL';
    input.priority_review_required=true;input.priority_reviewed_by=null;input.priority_reviewed_at=null;
    const {pricing,cost,policies,workflow}=await prepareSubmission(db,input,previous?.request_snapshot?.requester_role ?? actor.role);
    const columns = Object.keys(input);
    const values = columns.map(key=>['packages','project_details'].includes(key)&&input[key]!=null ? JSON.stringify(input[key]) : input[key]);
    const extra = [actor.id, cost, JSON.stringify(pricing), JSON.stringify(policies)];
    const request = requestId ? (await db.query(`UPDATE delivery_requests SET ${columns.map((c,i)=>`${c}=$${i+1}`).join(',')},
      estimated_cost_rm=$${values.length+1},pricing_snapshot=$${values.length+2},policy_snapshot=$${values.length+3},status='PENDING',updated_at=NOW()
      WHERE id=$${values.length+4} RETURNING *`,[...values,cost,JSON.stringify(pricing),JSON.stringify(policies),requestId])).rows[0] :
      (await db.query(`INSERT INTO delivery_requests (${columns.join(',')},requested_by,estimated_cost_rm,pricing_snapshot,policy_snapshot)
      VALUES (${[...values, ...extra].map((_, i) => `$${i + 1}`).join(',')}) RETURNING *`, [...values, ...extra])).rows[0];
    if (previous) await db.query('UPDATE delivery_approval_instances SET superseded_at=NOW() WHERE id=$1',[previous.id]);
    const instance = await createApprovalSnapshot(db,request,workflow,previous?.request_snapshot?.requester_role ?? actor.role);
    if(requestId) await db.query(`INSERT INTO configuration_audit_records(actor_id,entity_type,entity_id,before_value,after_value) VALUES ($1,'request_correction',$2,$3,$4)`,
      [actor.id,String(requestId),JSON.stringify({approval_instance_id:previous?.id,so_number:before.so_number,po_number:before.po_number,po_numbers:before.po_numbers}),JSON.stringify({reason,approval_instance_id:instance.id,so_number:request.so_number,po_number:request.po_number,po_numbers:request.po_numbers})]);
    if(requestId) await notifyRequestAmendment(db,actor,before,request,'REQUEST',reason);
    await rememberLocality(db,actor,request);
    return {request, approval_instance: instance};
}

async function prepareSubmission(db,input,requesterRole) {
  const pricing=(await db.query('SELECT * FROM delivery_pricing WHERE delivery_type=$1',[input.delivery_type])).rows[0];
  check(pricing,422,'Management must configure pricing before submission');
  const cost=(await db.query('SELECT round($1::numeric + $2::numeric * $3::numeric,2) AS cost',[pricing.base_cost_rm,pricing.per_kg_rm,input.shipment_weight_kg])).rows[0].cost;
  check(Number(cost)<=9999999999.99,422,'Calculated cost exceeds supported range');
  const facts={...input,estimated_cost_rm:cost,requester_role:requesterRole};
  const policies=(await db.query('SELECT * FROM business_policy_rules WHERE is_active=TRUE ORDER BY priority,id')).rows;
  enforcePolicies(policies,facts);
  let workflow;
  try {workflow=await selectApprovalWorkflow(facts,db);}
  catch(error){
    if(['No matching approval workflow','Conflicting approval workflows','Workflow has no approval steps'].includes(error.message))throw new HttpError(422,error.message);
    throw error;
  }
  check(workflow.steps.some(s=>s.is_required),422,'Workflow needs a required approval step');
  return {pricing,cost,policies,workflow};
}

// Validation-only preview: do not insert requests, snapshots, audit or localities.
export async function previewSubmission(db,actor,body) {
  const input=requestInput(body);
  await resolveBusinessDetails(db,input);
  Object.assign(input,{packages:[],priority:'NORMAL',urgency:'NORMAL',priority_review_required:true,priority_reviewed_by:null,priority_reviewed_at:null});
  return {input,...await prepareSubmission(db,input,actor.role),requester_role:actor.role};
}

// A new snapshot never rewrites earlier steps or decisions.
export async function createApprovalSnapshot(db,request,workflow,requesterRole) {
    const {pricing_snapshot,policy_snapshot,...publicSnapshot}=request;
    const instance = (await db.query(`INSERT INTO delivery_approval_instances(delivery_request_id,source_workflow_id,workflow_name_snapshot,conditions_snapshot,request_snapshot)
      VALUES ($1,$2,$3,$4,$5) RETURNING *`, [request.id, workflow.workflow_id, workflow.workflow_name, JSON.stringify(workflow.conditions),JSON.stringify({...publicSnapshot,requester_role:requesterRole})])).rows[0];
    const first = Math.min(...workflow.steps.filter(s => s.is_required).map(s => s.step_order));
    for (const step of workflow.steps) {
      await db.query(`INSERT INTO delivery_approval_instance_steps(approval_instance_id,step_order,approver_role,is_required,status)
        VALUES ($1,$2,$3,$4,$5)`, [instance.id, step.step_order, step.approver_role, step.is_required, !step.is_required ? 'SKIPPED' : step.step_order === first ? 'READY' : 'WAITING']);
    }
    return instance;
}

export async function correctRequest(pool, actor, requestId, body) {
  bodyObject(body,['request','reason','approval_instance_id']);
  return submit(pool,actor,body.request,requestId,text(body.reason,'Correction reason',1000),scalarId(body.approval_instance_id));
}

export function canRead(actor, request) {
  return ['LOGISTICS', 'MANAGEMENT', 'ADMIN'].includes(actor.role) || String(request.requested_by) === String(actor.id);
}

export async function savePackaging(pool, actor, requestId, body) {
  check(actor.role === 'LOGISTICS', 403, 'Only Logistics can edit packaging');
  bodyObject(body, ['packages', 'expected_packages', 'approval_instance_id','reason']);
  const reason=body.reason===undefined?'Logistics updated packaging':text(body.reason,'Packaging change reason',1000);
  check(Array.isArray(body.packages) && Array.isArray(body.expected_packages), 400, 'Packaging and previous packaging are required');
  const packages = packageInput(body.packages);
  const instanceId = scalarId(body.approval_instance_id);
  return transaction(pool, async db => {
    actor = await authorizeActor(db, actor, ['LOGISTICS'], 'Only Logistics can edit packaging');
    const request = (await db.query('SELECT * FROM delivery_requests WHERE id=$1 FOR UPDATE', [requestId])).rows[0];
    check(request, 404, 'Request not found');
    check(request.status === 'PENDING', 409, 'Packaging can only be edited during pending Logistics review');
    const instance = (await db.query('SELECT * FROM delivery_approval_instances WHERE delivery_request_id=$1 AND superseded_at IS NULL', [requestId])).rows[0];
    check(String(instance?.id) === instanceId && instance.status === 'PENDING', 409, 'This request changed. Refresh before saving packaging');
    check(!(await db.query("SELECT 1 FROM delivery_approval_instance_steps WHERE approval_instance_id=$1 AND approver_role='LOGISTICS' AND status='APPROVED'", [instanceId])).rowCount, 409, 'Packaging is locked after Logistics review');
    check((await db.query('SELECT $1::jsonb=$2::jsonb AS unchanged', [JSON.stringify(request.packages ?? []), JSON.stringify(body.expected_packages)])).rows[0].unchanged, 409, 'Packaging changed since you opened it. Refresh before saving');
    await db.query('UPDATE delivery_requests SET packages=$2::jsonb,updated_at=NOW() WHERE id=$1', [requestId, JSON.stringify(packages)]);
    await db.query(`INSERT INTO configuration_audit_records(actor_id,entity_type,entity_id,before_value,after_value)
      VALUES ($1,'request_packaging',$2,$3,$4)`, [actor.id, String(requestId), JSON.stringify({packages:request.packages ?? []}), JSON.stringify({packages,approval_instance_id:instanceId,reason})]);
    await notifyRequestAmendment(db,actor,request,{...request,packages},'PACKAGING',reason);
    return {packages};
  });
}
export async function detail(pool, actor, requestId) {
  return transaction(pool, async db => {
  await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  const request = (await db.query("SELECT *, to_char(requested_date,'YYYY-MM-DD') AS requested_date FROM delivery_requests WHERE id=$1", [requestId])).rows[0];
  check(request && canRead(actor, request), 404, 'Request not found');
  const instance = (await db.query('SELECT * FROM delivery_approval_instances WHERE delivery_request_id=$1 AND superseded_at IS NULL', [requestId])).rows[0] ?? null;
  const steps = instance ? (await db.query('SELECT * FROM delivery_approval_instance_steps WHERE approval_instance_id=$1 ORDER BY step_order,id', [instance.id])).rows : [];
  const history = (await db.query('SELECT * FROM delivery_approval_records WHERE delivery_request_id=$1 ORDER BY decided_at,id', [requestId])).rows;
  const pods=(await db.query(`SELECT p.id,p.schedule_id,p.outcome,p.submitted_at,p.recipient_name,p.order_snapshot,
    c.confirmed_by,c.remarks AS confirmation_remarks,c.confirmed_at,u.full_name AS confirmer_name
    FROM pod_submissions p JOIN delivery_schedules s ON s.id=p.schedule_id LEFT JOIN carrier_pod_confirmations c ON c.pod_submission_id=p.id
    LEFT JOIN app_users u ON u.id=c.confirmed_by WHERE s.delivery_request_id=$1 ORDER BY p.id`,[requestId])).rows;
  const schedules = (await db.query(`SELECT s.*, (s.status='PLANNED' AND s.transport_mode='INTERNAL' AND s.trip_id IS NULL
    AND clock_timestamp()>=s.created_at AND clock_timestamp()<=s.created_at+INTERVAL '30 minutes' AND clock_timestamp()<s.scheduled_start
    AND NOT EXISTS(SELECT 1 FROM pod_links l WHERE l.schedule_id=s.id)
    AND NOT EXISTS(SELECT 1 FROM pod_submissions p WHERE p.schedule_id=s.id)
    AND NOT EXISTS(SELECT 1 FROM pod_photos p WHERE p.schedule_id=s.id)
    AND NOT EXISTS(SELECT 1 FROM schedule_change_requests c WHERE c.schedule_id=s.id AND c.status='PENDING')) AS resource_correction_allowed
    FROM delivery_schedules s WHERE delivery_request_id=$1 ORDER BY id`, [requestId])).rows;
  const batches=await batchList(db,requestId);
  // Policy and pricing configuration are restricted; callers see the authoritative result.
  const {policy_snapshot, pricing_snapshot, ...publicRequest} = request;
  const previous_approvals = (await db.query('SELECT * FROM delivery_approval_instances WHERE delivery_request_id=$1 AND superseded_at IS NOT NULL ORDER BY id',[requestId])).rows;
  const changes = (await db.query(`SELECT actor_id,entity_type,before_value,after_value,created_at FROM configuration_audit_records
    WHERE (entity_type IN ('request_correction','request_packaging','request_priority') AND entity_id=$1) OR (entity_type='schedule' AND after_value->>'delivery_request_id'=$1) ORDER BY id`,[String(requestId)])).rows;
  return {request: publicRequest, approval_instance: instance, steps, history, schedules, previous_approvals, changes,pods,batches,fulfilment_status:batchProgress(batches,schedules)};
  });
}

export async function decide(pool, actor, requestId, stepId, body) {
  check(['APPROVED', 'REJECTED'].includes(body.decision), 400, 'decision must be APPROVED or REJECTED');
  const remarks = text(body.remarks, 'remarks', 2000, body.decision === 'REJECTED');
  return transaction(pool, async db => {
    actor = await authorizeActor(db, actor, ['LOGISTICS', 'MANAGEMENT', 'ADMIN'], 'Only the snapshot approver role can decide this step');
    const request = (await db.query('SELECT * FROM delivery_requests WHERE id=$1 FOR UPDATE', [requestId])).rows[0];
    check(request, 404, 'Request not found');
    check(String(request.requested_by) !== String(actor.id), 403, 'Self approval is forbidden');
    check(request.status === 'PENDING', 409, 'Request is not pending');
    const instance = (await db.query('SELECT * FROM delivery_approval_instances WHERE delivery_request_id=$1 AND superseded_at IS NULL', [requestId])).rows[0];
    check(instance?.status === 'PENDING', 409, 'Approval instance is not pending');
    const step = (await db.query('SELECT * FROM delivery_approval_instance_steps WHERE id=$1 AND approval_instance_id=$2', [stepId, instance.id])).rows[0];
    check(step, 404, 'Approval step not found');
    check(step.approver_role === actor.role, 403, 'Only the snapshot approver role can decide this step');
    check(step.status === 'READY', 409, 'Step is not ready or was already decided');
    if(body.decision==='APPROVED') check(!request.priority_review_required,422,'Logistics or Management must review priority and urgency before approval');
    if (actor.role === 'LOGISTICS' && body.decision === 'APPROVED') check(request.packages?.length > 0, 422, 'Complete and save packaging details before Logistics approval');
    await db.query('UPDATE delivery_approval_instance_steps SET status=$2 WHERE id=$1', [step.id, body.decision]);
    await db.query(`INSERT INTO delivery_approval_records(delivery_request_id,approval_instance_step_id,decided_by,decision,remarks)
      VALUES ($1,$2,$3,$4,$5)`, [requestId, step.id, actor.id, body.decision, remarks]);
    let status = 'PENDING';
    if (body.decision === 'REJECTED') {
      status = 'REJECTED';
      await db.query("UPDATE delivery_approval_instance_steps SET status='SKIPPED' WHERE approval_instance_id=$1 AND status IN ('WAITING','READY')", [instance.id]);
    } else {
      const remaining = (await db.query("SELECT * FROM delivery_approval_instance_steps WHERE approval_instance_id=$1 AND is_required=TRUE AND status IN ('WAITING','READY') ORDER BY step_order,id", [instance.id])).rows;
      if (!remaining.length) status = 'APPROVED';
      else if (!remaining.some(s => s.status === 'READY')) await db.query("UPDATE delivery_approval_instance_steps SET status='READY' WHERE approval_instance_id=$1 AND step_order=$2 AND status='WAITING'", [instance.id, remaining[0].step_order]);
    }
    await db.query("UPDATE delivery_approval_instances SET status=$2::varchar,completed_at=CASE WHEN $2::varchar='PENDING' THEN NULL ELSE NOW() END WHERE id=$1", [instance.id, status]);
    await db.query('UPDATE delivery_requests SET status=$2,updated_at=NOW() WHERE id=$1', [requestId, status]);
    if(status!=='PENDING'){
      const name=(await db.query('SELECT full_name FROM app_users WHERE id=$1',[actor.id])).rows[0].full_name;
      await notifyStatus(db,[request.requested_by],request.id,`request-decision:${instance.id}`,
        status==='APPROVED'?'REQUEST_APPROVED':'REQUEST_REJECTED',orderReferences(request),{
          decided_by:name,remarks,
          message:status==='APPROVED'?'Request approved. Awaiting Logistics scheduling.':'Request rejected. Review the rejection reason.',
        });
    }
    return {request_id: requestId, status};
  });
}

export async function schedule(pool, actor, requestId, body) {
  return transaction(pool, db => scheduleInTransaction(db, actor, requestId, body));
}

// Booking, allocation and link can share one transaction.
export async function scheduleInTransaction(db, actor, requestId, body, allocation = null) {
    await db.query('SELECT pg_advisory_xact_lock($1)', [SCHEDULING_LOCK]);
    let request = (await db.query("SELECT *,to_char(requested_date,'YYYY-MM-DD') AS requested_date FROM delivery_requests WHERE id=$1 FOR UPDATE", [requestId])).rows[0];
    check(request, 404, 'Request not found');
    check(request.status === 'APPROVED', 409, 'Only approved requests can be scheduled');
    check(!request.priority_review_required,409,'Logistics or Management must review priority and urgency before scheduling');
    bodyObject(body,['vehicle_id','driver_id','scheduled_start','scheduled_end','batch_id']);
    const batch=await batchContext(db,request,body.batch_id);
    request=batchRequest(request,batch,body.scheduled_start);
    const {batch_id,...scheduleBody}=body;
    const input = scheduleInput(scheduleBody, request);
    let approvedCost=null;
    if(request.delivery_type==='PROJECT'&&request.requires_project_cost_approval){
      check(allocation&&String(allocation.delivery_request_id)===String(requestId)
        &&String(allocation.batch_id??'')===String(batch?.id??''),409,'Use Allocate resources and obtain Management cost approval before booking this Project / Event delivery');
      approvedCost=await approvedProjectFleetCost(db,actor,allocation);
      const plan=approvedCost.scope_snapshot.plan;
      const approvedEnd=+new Date(plan.work_end)+plan.buffer_minutes*60000;
      check(String(plan.vehicle_id)===String(input.vehicle)&&String(plan.driver_id)===String(input.driver)
        &&+new Date(plan.scheduled_start)===+new Date(input.start)&&approvedEnd===+new Date(input.end),
        409,'Booking must match the Management-approved cost scope');
    }
    // Every scheduler locks the resource rows before checking overlaps.
    const vehicle = (await db.query('SELECT * FROM vehicles WHERE id=$1 FOR UPDATE', [input.vehicle])).rows[0];
    check(vehicle?.is_active, 422, 'Vehicle is unavailable');
    check(vehicle.capacity_confirmed && vehicle.max_load_kg != null && Number(vehicle.max_load_kg) >= Number(request.shipment_weight_kg), 422, 'Vehicle capacity is missing or insufficient');
    check(!request.requested_vehicle_type || request.requested_vehicle_type === vehicle.vehicle_type, 422, 'Vehicle type does not match request');
    if (input.driver) {
      const driver = (await db.query('SELECT * FROM app_users WHERE id=$1 FOR UPDATE', [input.driver])).rows[0];
      check(driver?.is_active && driver.role === 'DRIVER', 422, 'Active driver required');
    }
    const conflict = (await db.query(`SELECT s.*,v.plate_number,u.full_name AS driver_name FROM delivery_schedules s
      LEFT JOIN vehicles v ON v.id=s.vehicle_id LEFT JOIN app_users u ON u.id=s.driver_id WHERE s.status<>'CANCELLED' AND
      ((s.delivery_request_id=$1 AND ($6::bigint IS NULL OR s.batch_id=$6)) OR ((s.vehicle_id=$2 OR ($3::bigint IS NOT NULL AND s.driver_id=$3)) AND s.scheduled_start<$5 AND s.scheduled_end>$4)) ORDER BY s.id LIMIT 1`, [requestId, input.vehicle, input.driver, input.start, input.end,batch?.id ?? null])).rows[0];
    if(conflict) {
      if(String(conflict.delivery_request_id)===String(requestId) && (!batch || String(conflict.batch_id)===String(batch.id))) throw new HttpError(409,'This request or batch already has a schedule. Refresh to see it; use resource correction or request Management approval for reallocation');
      const resource = String(conflict.driver_id)===String(input.driver) ? `Driver ${conflict.driver_name}` : `Vehicle ${conflict.plate_number}`;
      const format = value => new Intl.DateTimeFormat('en-MY',{timeZone:'Asia/Kuala_Lumpur',dateStyle:'medium',timeStyle:'short'}).format(value);
      throw new HttpError(409,`${resource} is booked for DF-${String(conflict.delivery_request_id).padStart(4,'0')}, ${format(conflict.scheduled_start)} to ${format(conflict.scheduled_end)} (Malaysia time). Choose available resources, or request Management approval to release the existing booking`);
    }
    check(!await resourceConflict(db, input.vehicle, input.driver, input.start, input.end), 409, 'Vehicle or driver is reserved for a trip or schedule');
    const saved=(await db.query(`INSERT INTO delivery_schedules(delivery_request_id,vehicle_id,driver_id,scheduled_start,scheduled_end,scheduled_by,batch_id,project_cost_approval_id)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`, [requestId, input.vehicle, input.driver, input.start, input.end, actor.id,batch?.id ?? null,approvedCost?.id??null])).rows[0];
    if(approvedCost){
      await db.query("UPDATE project_fleet_cost_approvals SET status='USED',used_schedule_id=$2 WHERE id=$1",[approvedCost.id,saved.id]);
      await db.query(`INSERT INTO configuration_audit_records(actor_id,entity_type,entity_id,before_value,after_value)
        VALUES($1,'project_fleet_cost',$2,$3,$4)`,[actor.id,approvedCost.id,JSON.stringify({status:'APPROVED'}),JSON.stringify({status:'USED',schedule_id:saved.id})]);
    }
    await notifyBatchSchedule(db,actor,saved);return saved;
}

export async function undoSchedule(pool, actor, scheduleId, body) {
  bodyObject(body,['reason']);
  text(body.reason,'Reason',1000);
  check(false,409,'Direct cancellation is no longer permitted. Request Management approval to release this booking, or use the 30-minute resource correction without changing its time');
}
