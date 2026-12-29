import {check,HttpError} from '../errors.js';
import {authorizeActor} from '../auth.js';
import {bodyObject,scalarId,text} from '../validation.js';
import {transaction,CONFIG_LOCK,createApprovalSnapshot} from './deliveries.js';
import {SCHEDULING_LOCK} from './trips.js';
import {enforcePolicies} from './rules.js';
import {selectApprovalWorkflow} from './approvalRuleEngine.js';
import {audit} from './configuration.js';
import {notifyRequestAmendment} from './requestUpdates.js';

export async function reviewPriority(pool,actor,requestId,body) {
  check(['LOGISTICS','MANAGEMENT'].includes(actor.role),403,'Only Logistics or Management can decide priority and urgency');
  bodyObject(body,['priority','urgency','approval_instance_id','reason']);
  check(['LOW','NORMAL','HIGH'].includes(body.priority) && ['NORMAL','URGENT'].includes(body.urgency),400,'Invalid priority or urgency');
  const expected=scalarId(body.approval_instance_id),reason=text(body.reason,'Review reason',1000);
  return transaction(pool,async db=>{
    await db.query('SELECT pg_advisory_xact_lock_shared($1)',[CONFIG_LOCK]);
    await db.query('SELECT pg_advisory_xact_lock($1)',[SCHEDULING_LOCK]);
    actor=await authorizeActor(db,actor,['LOGISTICS','MANAGEMENT'],'Only Logistics or Management can decide priority and urgency');
    const before=(await db.query("SELECT *,to_char(requested_date,'YYYY-MM-DD') AS requested_date FROM delivery_requests WHERE id=$1 FOR UPDATE",[requestId])).rows[0];
    check(before,404,'Request not found');
    check(!(await db.query("SELECT 1 FROM delivery_batches WHERE delivery_request_id=$1 AND status='OPEN'",[requestId])).rowCount,409,'Priority is locked after a delivery batch plan is created');
    check(['PENDING','APPROVED'].includes(before.status),409,'Only pending or approved unscheduled requests can be reviewed');
    check(!(await db.query("SELECT 1 FROM delivery_schedules WHERE delivery_request_id=$1 AND status<>'CANCELLED'",[requestId])).rowCount,409,'Request Management approval to release the planned booking first. Started or completed deliveries cannot be reprioritized');
    const previous=(await db.query('SELECT * FROM delivery_approval_instances WHERE delivery_request_id=$1 AND superseded_at IS NULL',[requestId])).rows[0];
    check(previous && String(previous.id)===expected,409,'Request changed. Refresh before reviewing priority');
    const requesterRole=previous.request_snapshot.requester_role ?? (await db.query('SELECT role FROM app_users WHERE id=$1',[before.requested_by])).rows[0]?.role;
    const facts={...before,priority:body.priority,urgency:body.urgency,requester_role:requesterRole};
    const policies=(await db.query('SELECT * FROM business_policy_rules WHERE is_active=TRUE ORDER BY priority,id')).rows;
    enforcePolicies(policies,facts);
    let workflow;
    try {workflow=await selectApprovalWorkflow(facts,db);}
    catch(error){if(['No matching approval workflow','Conflicting approval workflows','Workflow has no approval steps'].includes(error.message))throw new HttpError(422,error.message);throw error;}
    check(workflow.steps.some(s=>s.is_required),422,'Workflow needs a required approval step');
    const request=(await db.query(`UPDATE delivery_requests SET priority=$2,urgency=$3,priority_review_required=FALSE,
      priority_reviewed_by=$4,priority_reviewed_at=NOW(),policy_snapshot=$5,status='PENDING',updated_at=NOW() WHERE id=$1 RETURNING *`,[requestId,body.priority,body.urgency,actor.id,JSON.stringify(policies)])).rows[0];
    await db.query('UPDATE delivery_approval_instances SET superseded_at=NOW() WHERE id=$1',[previous.id]);
    const instance=await createApprovalSnapshot(db,request,workflow,facts.requester_role);
    await audit(db,actor,'request_priority',requestId,{priority:before.priority,urgency:before.urgency,approval_instance_id:previous.id,review_required:before.priority_review_required},
      {priority:request.priority,urgency:request.urgency,approval_instance_id:instance.id,review_required:false,reviewer_role:actor.role,reason});
    const {pricing_snapshot,policy_snapshot,...publicRequest}=request;
    await notifyRequestAmendment(db,actor,before,request,'PRIORITY',reason);
    return {request:publicRequest,approval_instance:instance};
  });
}
