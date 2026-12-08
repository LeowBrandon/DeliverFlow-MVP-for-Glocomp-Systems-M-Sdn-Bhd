import {useState} from 'react'
import {useAction,useQuery} from './hooks'
import {Feedback,Field,QueryState,Refresh} from './components'
import {reportValue} from './managementReportModel'
import {timeLabel} from './model'

const rm=value=>value==null?'Not recorded':reportValue({unit:'RM',value})
export default function ActualCost({api,user,schedule,batch}) {
  const [open,setOpen]=useState(false)
  return <details className="panel-padding actual-cost" onToggle={e=>setOpen(e.currentTarget.open)}><summary>Actual delivery cost · Schedule #{schedule.id}{batch?.do_number&&` · DO ${batch.do_number}`}</summary>{open&&<CostDetail api={api} user={user} schedule={schedule}/>}</details>
}
function CostDetail({api,user,schedule}) {
  const query=useQuery(api,`/schedules/${schedule.id}/actual-cost`)
  return <QueryState query={query}>{query.data&&<><p>Recorded cost: <strong>{rm(query.data.cost?.actual_cost_rm)}</strong>{query.data.cost&&<> · {query.data.cost.recorder_name} · {timeLabel(query.data.cost.updated_at)}</>}</p>
    <p className="hint">This is the billed amount allocated to this delivery attempt, in RM. For a shared trip, record only this delivery's portion. Include a failed attempt's charge here, and record any retry separately. Saving a cost does not change approval or delivery status.</p>
    {user.role==='LOGISTICS'&&<CostForm key={query.data.cost?.version??0} api={api} schedule={schedule} cost={query.data.cost} onSaved={query.reload}/>}
    {query.data.cost?.invoice_reference&&<p>Invoice reference: {query.data.cost.invoice_reference}</p>}{query.data.cost?.notes&&<p className="preserve-lines">{query.data.cost.notes}</p>}
    <details><summary>Cost history ({query.data.history.length})</summary>{query.data.history.map(row=><div className="history-entry" key={row.id}><strong>{rm(row.actual_cost_rm)} · Version {row.version}</strong><p>{row.recorder_name} · {timeLabel(row.recorded_at)}</p>{row.invoice_reference&&<p>Invoice: {row.invoice_reference}</p>}{row.notes&&<p className="preserve-lines">{row.notes}</p>}{row.change_reason&&<p className="preserve-lines">Correction reason: {row.change_reason}</p>}</div>)}</details>
    <Refresh onClick={query.reload} disabled={query.loading}/>
  </>}</QueryState>
}
function CostForm({api,schedule,cost,onSaved}) {
  const action=useAction()
  async function save(e) {
    e.preventDefault();const data=new FormData(e.currentTarget)
    await action.run(async()=>{await api.request(`/schedules/${schedule.id}/actual-cost`,{method:'PUT',body:{actual_cost_rm:data.get('amount').trim(),invoice_reference:data.get('invoice'),notes:data.get('notes'),expected_version:cost?.version??0,...(cost?{change_reason:data.get('reason')}:{})}});onSaved()})
  }
  return <form className="actual-cost-form" onSubmit={save}><Feedback {...action}/><Field label="Actual billed cost (RM) *"><input name="amount" type="number" min="0" max="9999999999.99" step="0.01" required defaultValue={cost?.actual_cost_rm??''} disabled={action.busy}/></Field>
    <Field label="Invoice reference (optional)"><input name="invoice" maxLength={150} defaultValue={cost?.invoice_reference??''} disabled={action.busy}/></Field>
    <Field label="Cost notes (optional)"><textarea name="notes" rows={2} maxLength={1000} defaultValue={cost?.notes??''} disabled={action.busy}/></Field>
    {cost&&<Field label="Reason for correcting this cost *"><textarea name="reason" required maxLength={1000} rows={2} disabled={action.busy}/></Field>}
    <button className="secondary" disabled={action.busy}>{cost?'Save cost correction':'Record actual cost'}</button><p className="hint">Leave unrecorded if the amount is unknown. Enter 0 only when you have confirmed there is no charge.</p>
  </form>
}
