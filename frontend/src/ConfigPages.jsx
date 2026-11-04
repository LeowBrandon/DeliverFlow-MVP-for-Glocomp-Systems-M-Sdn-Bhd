import { useState } from 'react'
import OwnFleetRates from './OwnFleetRates'
import { useAction, useQuery } from './hooks'
import { Badge, Empty, Feedback, Field, Icon, PageHeading, QueryState, Refresh } from './components'
import { buildConditions, conditionDraft, conditionFields, money, operatorNames, roleNames, timeLabel } from './model'

function ConditionsEditor({draft, setDraft}) {
  function edit(group, index, patch) { setDraft(d => ({...d, [group]: d[group].map((r, i) => i === index ? {...r, ...patch} : r)})) }
  return <fieldset className="conditions"><legend>Match conditions</legend><p className="hint">Use backend values such as NORMAL / PROJECT, URGENT, LARGE or SALES. Both groups apply when populated. No conditions means a catch-all.</p>{['all', 'any'].map(group => <div className="condition-group" key={group}><div className="subheading"><strong>{group === 'all' ? 'All of these must match' : 'At least one of these must match'}</strong><button type="button" className="text-button" onClick={() => setDraft(d => ({...d, [group]: [...d[group], {field: 'delivery_type', op: 'eq', value: 'NORMAL'}]}))}><Icon name="plus" size={15}/>Add condition</button></div>{draft[group].map((row, index) => <div className="condition-row" key={index}>
    <Field label={`${group} condition ${index + 1}: field`}><select value={row.field} onChange={e => edit(group, index, {field: e.target.value, op: 'eq', value: ''})}>{Object.entries(conditionFields).map(([key, [name]]) => <option key={key} value={key}>{name}</option>)}</select></Field>
    <Field label="Operator"><select value={row.op} onChange={e => edit(group, index, {op: e.target.value, value: e.target.value === 'exists' ? 'true' : ''})}>{Object.entries(operatorNames).filter(([key]) => conditionFields[row.field]?.[1] === 'number' || !['gt', 'gte', 'lt', 'lte'].includes(key)).map(([key, name]) => <option key={key} value={key}>{name}</option>)}</select></Field>
    <Field label="Value" hint={['in', 'not_in'].includes(row.op) ? 'One value per line.' : undefined}>{row.op === 'exists' ? <select value={row.value} onChange={e => edit(group, index, {value: e.target.value})}><option value="true">Present</option><option value="false">Missing</option></select> : ['in', 'not_in'].includes(row.op) ? <textarea required rows={2} value={row.value} onChange={e => edit(group, index, {value: e.target.value})}/> : <input required type={conditionFields[row.field]?.[1] === 'number' ? 'number' : 'text'} step="any" value={row.value} onChange={e => edit(group, index, {value: e.target.value})}/>}</Field>
    <button type="button" className="icon-button remove-condition" aria-label={`Remove ${group} condition ${index + 1}`} onClick={() => setDraft(d => ({...d, [group]: d[group].filter((_, i) => i !== index)}))}>×</button>
  </div>)}</div>)}</fieldset>
}

function ConfigurationEditor({api, kind, initial, onSaved, onClose}) {
  const policy = kind === 'policies', action = useAction()
  const [draft, setDraft] = useState(() => conditionDraft(initial?.conditions))
  const [steps, setSteps] = useState(() => initial?.steps?.map(({step_order, approver_role, is_required}) => ({step_order, approver_role, is_required})) ?? [{step_order: 1, approver_role: 'LOGISTICS', is_required: true}])
  const [actionType, setActionType] = useState(initial?.actions?.type ?? 'REJECT')
  const [requiredFields, setRequiredFields] = useState(initial?.actions?.fields ?? [])
  async function save(e) {
    e.preventDefault(); const form = new FormData(e.currentTarget)
    await action.run(async () => {
      const body = {[policy ? 'rule_name' : 'name']: form.get('name').trim(), description: form.get('description').trim() || null,
        priority: Number(form.get('priority')), is_active: form.get('is_active') === 'on', conditions: buildConditions(draft)}
      if (policy) {
        if (actionType === 'REQUIRE' && !requiredFields.length) throw new Error('Select at least one required field.')
        body.actions = {type: actionType, message: form.get('message').trim(), ...(actionType === 'REQUIRE' ? {fields: requiredFields} : {})}
      } else body.steps = steps.map(s => ({...s, step_order: Number(s.step_order)}))
      const saved = await api.request(`/config/${kind}${initial?.id ? `/${initial.id}` : ''}`, {method: initial?.id ? 'PUT' : 'POST', body})
      onSaved(saved)
    })
  }
  function editStep(index, patch) { setSteps(rows => rows.map((r, i) => i === index ? {...r, ...patch} : r)) }
  return <form className="panel form-panel" onSubmit={save}><div className="panel-heading flush"><div><h2>{initial?.id ? 'Edit' : 'New'} {policy ? 'business policy' : 'approval workflow'}</h2><p>Changes apply to future submissions. Existing approval snapshots remain unchanged.</p></div><button type="button" className="text-button" onClick={onClose}>Close editor</button></div><Feedback {...action}/>
    <div className="form-grid"><Field label="Name *"><input name="name" defaultValue={initial?.[policy ? 'rule_name' : 'name'] ?? ''} required maxLength={150}/></Field><Field label="Priority *" hint="Lower numbers are evaluated first."><input name="priority" type="number" min="0" max="2147483647" step="1" defaultValue={initial?.priority ?? 100} required/></Field><Field label="Description" wide><textarea name="description" rows={2} maxLength={2000} defaultValue={initial?.description ?? ''}/></Field></div>
    <label className="check-label"><input type="checkbox" name="is_active" defaultChecked={initial?.is_active ?? false}/>Enabled for new submissions</label>
    <ConditionsEditor draft={draft} setDraft={setDraft}/>
    {policy ? <fieldset className="conditions"><legend>Validation action</legend><div className="form-grid"><Field label="When conditions match"><select value={actionType} onChange={e => setActionType(e.target.value)}><option value="REJECT">Reject the request</option><option value="REQUIRE">Require information</option></select></Field><Field label="Message shown to requester *"><input name="message" required maxLength={500} defaultValue={initial?.actions?.message ?? ''} placeholder="Explain how the requester can resolve this"/></Field></div>{actionType === 'REQUIRE' && <div className="checkbox-grid">{Object.entries(conditionFields).map(([key, [name]]) => <label className="check-label" key={key}><input type="checkbox" checked={requiredFields.includes(key)} onChange={e => setRequiredFields(fields => e.target.checked ? [...fields, key] : fields.filter(f => f !== key))}/>{name}</label>)}</div>}</fieldset> : <fieldset className="conditions"><legend>Approval levels</legend><p className="hint">Required roles at the same level must all approve before the next level. Optional steps are skipped by this MVP.</p>{steps.map((step, index) => <div className="step-editor" key={index}><Field label={`Step ${index + 1}: level`}><input type="number" min="1" max="100" step="1" required value={step.step_order} onChange={e => editStep(index, {step_order: e.target.value})}/></Field><Field label="Approver role"><select value={step.approver_role} onChange={e => editStep(index, {approver_role: e.target.value})}>{['LOGISTICS', 'MANAGEMENT', 'ADMIN'].map(r => <option key={r} value={r}>{roleNames[r]}</option>)}</select></Field><label className="check-label"><input type="checkbox" checked={step.is_required} onChange={e => editStep(index, {is_required: e.target.checked})}/>Required</label><button type="button" className="icon-button" aria-label={`Remove step ${index + 1}`} onClick={() => setSteps(rows => rows.filter((_, i) => i !== index))}>×</button></div>)}<button type="button" className="secondary compact" onClick={() => setSteps(rows => [...rows, {step_order: Math.max(0, ...rows.map(r => Number(r.step_order))) + 1, approver_role: 'MANAGEMENT', is_required: true}])}><Icon name="plus" size={16}/>Add approval step</button></fieldset>}
    <div className="form-footer"><span>Configuration changes are audited.</span><button className="primary" disabled={action.busy}>{action.busy ? 'Saving…' : 'Save configuration'}</button></div>
  </form>
}

export function Configuration({api, kind}) {
  const query = useQuery(api, `/config/${kind}`), [selected, setSelected] = useState(null), [notice, setNotice] = useState('')
  const policy = kind === 'policies'
  return <><PageHeading eyebrow="MANAGEMENT" title={policy ? 'Business policies' : 'Rules & workflow'} action={<button className="primary" onClick={() => {setSelected({}); setNotice('')}}><Icon name="plus" size={17}/>{policy ? 'New policy' : 'New workflow'}</button>}>{policy ? 'Validate incoming requests with configurable conditions and clear rejection messages.' : 'Set approval conditions, levels, required roles and workflow priority.'}</PageHeading><Feedback notice={notice}/>
    {selected && <ConfigurationEditor key={`${selected.id ?? 'new'}:${selected.updated_at ?? ''}`} api={api} kind={kind} initial={selected} onClose={() => setSelected(null)} onSaved={() => {setSelected(null); setNotice('Configuration saved and audited.'); query.reload()}}/>}
    <section className="panel"><div className="panel-heading"><div><h2>{policy ? 'Configured policies' : 'Configured workflows'}</h2><p>{policy ? 'All enabled policies are evaluated in priority order.' : 'The matching workflow with the lowest priority number wins. Ties at the winning priority block submission.'}</p></div><Refresh onClick={query.reload} disabled={query.loading}/></div><QueryState query={query}>{!query.data?.length ? <Empty>{policy ? 'Create your first business policy.' : 'Create a workflow before accepting submissions.'}</Empty> : <div className="config-list">{query.data.map(item => <article className="config-card" key={item.id}><div><div className="config-title"><h3>{item[policy ? 'rule_name' : 'name']}</h3><Badge value={item.is_active ? 'ACTIVE' : 'DISABLED'}/></div><p>{item.description || 'No description'}</p><div className="config-meta"><span>Priority {item.priority}</span>{!policy && <span>{item.steps.map(s => `${s.step_order}. ${roleNames[s.approver_role]}${s.is_required ? '' : ' (optional)'}`).join(' → ')}</span>}{policy && <span>{item.actions.type === 'REQUIRE' ? 'Require information' : 'Reject matching requests'}</span>}</div></div><button className="secondary compact" onClick={() => {setSelected(item); setNotice('')}}>Edit</button></article>)}</div>}</QueryState></section>
  </>
}

function PricingCard({api, type, initial, onSaved}) {
  const action = useAction()
  async function save(e) {
    e.preventDefault(); const form = new FormData(e.currentTarget)
    await action.run(async notice => {
      await api.request(`/config/pricing/${type}`, {method: 'PUT', body: {base_cost_rm: Number(form.get('base_cost_rm')), per_kg_rm: Number(form.get('per_kg_rm'))}})
      notice('Pricing saved and audited.'); onSaved()
    })
  }
  return <form className="panel form-panel" onSubmit={save}><div className="panel-heading flush"><h2>{type === 'NORMAL' ? 'Normal delivery' : 'Project / Event'}</h2><Badge value={initial ? 'ACTIVE' : 'NOT_CONFIGURED'}/></div><Feedback {...action}/><div className="form-grid"><Field label="Base cost (RM) *"><input type="number" name="base_cost_rm" required min="0" max="9999999999.99" step="0.01" defaultValue={initial?.base_cost_rm ?? ''}/></Field><Field label="Cost per kg (RM) *"><input type="number" name="per_kg_rm" required min="0" max="9999999999.99" step="0.01" defaultValue={initial?.per_kg_rm ?? ''}/></Field></div><p className="hint">{initial ? `Current base: ${money(initial.base_cost_rm)} · last updated ${timeLabel(initial.updated_at)}` : 'Submission is blocked until pricing is configured.'}</p><div className="form-footer"><span>Applies to future submissions.</span><button className="primary" disabled={action.busy}>{action.busy ? 'Saving…' : 'Save pricing'}</button></div></form>
}
export function Pricing({api}) {
  const query = useQuery(api, '/config/pricing')
  return <><PageHeading eyebrow="MANAGEMENT" title="Delivery pricing" action={<Refresh onClick={query.reload}/>}>Configure approved rates used by the server to calculate delivery estimates.</PageHeading><div className="info-strip"><Icon name="lock"/><p>Estimate = base cost + cost per kilogram × declared shipment weight. Pricing changes do not alter existing requests or approval snapshots.</p></div><OwnFleetRates api={api}/><h2>Request submission pricing</h2><QueryState query={query}><div className="pricing-grid">{['NORMAL', 'PROJECT'].map(type => <PricingCard key={`${type}:${query.data?.find(r => r.delivery_type === type)?.updated_at ?? 'new'}`} api={api} type={type} initial={query.data?.find(r => r.delivery_type === type)} onSaved={query.reload}/>)}</div></QueryState></>
}

export function ConfigurationAudit({api}) {
  const query = useQuery(api, '/config/audit', 'pages')
  return <><PageHeading eyebrow="MANAGEMENT" title="Configuration audit" action={<Refresh onClick={query.reload}/>}>Review who changed workflows, policies, pricing and vehicle configuration.</PageHeading><section className="panel"><QueryState query={query}>{!query.data?.length ? <Empty>No configuration changes have been recorded.</Empty> : <div className="audit-list">{[...query.data].reverse().map(row => <article key={row.id}><div className="audit-header"><strong>{row.entity_type} · {row.entity_id}</strong><span>User #{row.actor_id} · {timeLabel(row.created_at)}</span></div><details><summary>View before / after</summary><div className="audit-values"><div><h4>Before</h4><pre>{JSON.stringify(row.before_value, null, 2)}</pre></div><div><h4>After</h4><pre>{JSON.stringify(row.after_value, null, 2)}</pre></div></div></details></article>)}</div>}</QueryState></section></>
}
