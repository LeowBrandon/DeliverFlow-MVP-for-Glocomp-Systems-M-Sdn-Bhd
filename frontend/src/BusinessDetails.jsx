import { Field, Feedback,PageHeading,QueryState } from './components'
import { useQuery,useAction } from './hooks'
import { useState } from 'react'
import {localitySuggestions} from './model'

export function DestinationDetails({api,initial}) {
  const query=useQuery(api,'/business-details')
  return <DestinationForm key={initial.destination_region ?? 'new'} query={query} initial={initial}/>
}

function DestinationForm({query,initial}) {
  const [region,setRegion]=useState(initial.destination_region ?? '')
  const [locality,setLocality]=useState(initial.delivery_locality ?? '')
  const mapping=query.data?.regions.find(r=>r.name===region)
  return <><Feedback error={query.error}/><div className="form-grid">
    <Field label="Destination state / region" hint={query.data && region && !mapping ? 'The recorded region is no longer available. Choose an active region before submitting a correction.' : undefined}><select name="destination_region" value={region} onChange={e=>{setRegion(e.target.value);setLocality('')}}><option value="">Choose a region, or enter the zone below</option>{query.data && region && !mapping && <option value={region}>{region} — previously recorded, no longer available</option>}{query.data?.regions.map(r=><option key={r.name}>{r.name}</option>)}</select></Field>
    <Field label="Delivery zone *" hint={region ? 'Mapped from Glocomp’s destination-region list.' : 'Use the zone agreed with Logistics for an existing or unmapped destination.'}>{region ? <input key="mapped-zone" name="delivery_zone" value={mapping?.delivery_zone ?? initial.delivery_zone ?? ''} readOnly required/> : <input key="manual-zone" name="delivery_zone" required defaultValue={initial.delivery_zone ?? ''} maxLength={100} list="business-zones"/>}</Field><datalist id="business-zones">{[...new Set((query.data?.regions ?? []).map(r=>r.delivery_zone))].map(z=><option key={z} value={z}/>)}</datalist>
    {(mapping?.requires_country ?? (region==='International')) && <Field label="Destination country *"><input name="destination_country" required maxLength={100} defaultValue={initial.destination_country ?? ''}/></Field>}
    <Field label="Delivery area / locality" hint={region ? `Choose an area in ${region}, or type a new one. New areas are saved after successful submission. The region’s zone stays unchanged.` : 'Choose a state / region to see its areas and save new suggestions. You can still enter an area manually.'}><input name="delivery_locality" list="business-localities" maxLength={100} value={locality} onChange={e=>setLocality(e.target.value)}/></Field><datalist id="business-localities">{localitySuggestions(query.data?.localities,region).map(l=><option key={l.id} value={l.name}/>)}</datalist>
    <Field label="Preferred transport option" hint="A preference for Logistics review. This does not book an external carrier."><select key={query.data?'loaded':'loading'} name="transport_service_code" defaultValue={initial.transport_service_code ?? ''}><option value="">Logistics to decide</option>{[...new Set((query.data?.services ?? []).map(s=>s.category))].map(category=><optgroup key={category} label={category}>{query.data.services.filter(s=>s.category===category).map(s=><option key={s.code} value={s.code}>{s.provider_name}</option>)}</optgroup>)}</select></Field>
  </div></>
}

export function BusinessConfiguration({api}) {
  const query=useQuery(api,'/config/business-details'),[selected,setSelected]=useState(null)
  return <><PageHeading eyebrow="MANAGEMENT" title="Business details">Maintain destination-zone mappings, delivery areas and preferred transport options. Existing request details are preserved.</PageHeading><QueryState query={query}>
    {selected && <BusinessEditor key={`${selected.kind}:${selected.key ?? 'new'}`} api={api} selected={selected} data={query.data} onSaved={()=>{setSelected(null);query.reload()}} onClose={()=>setSelected(null)}/>}
    <section className="panel form-panel"><h2>Destination regions</h2><p className="hint">Set the Zone in each region. Renaming a region moves its area suggestions; existing requests and scheduled trips keep their recorded details. Disable a region to remove it from new submissions.</p><button type="button" className="secondary" onClick={()=>setSelected({kind:'regions',row:{is_active:true}})}>Add destination region</button><div className="table-wrap"><table><thead><tr><th>Region</th><th>Zone</th><th>Status</th><th>Action</th></tr></thead><tbody>{query.data?.regions.map(row=><tr key={row.name}><td>{row.name}</td><td>{row.delivery_zone}</td><td>{row.is_active?'Active':'Disabled'}</td><td><button className="text-button" onClick={()=>setSelected({kind:'regions',key:row.name,row})}>Edit {row.name}</button></td></tr>)}</tbody></table></div></section>
    <section className="panel form-panel"><h2>Transport options</h2><p className="hint">Maintain categories, provider and company names here. Existing request and allocation snapshots retain their original provider details.</p><button type="button" className="secondary" onClick={()=>setSelected({kind:'services',row:{is_active:true}})}>Add transport option</button><div className="table-wrap"><table><thead><tr><th>Category</th><th>Provider</th><th>Company</th><th>Status</th><th>Action</th></tr></thead><tbody>{query.data?.services.map(row=><tr key={row.code}><td>{row.category}</td><td>{row.provider_name}</td><td>{row.company_name ?? 'Not specified'}</td><td>{row.is_active?'Active':'Disabled'}</td><td><button className="text-button" onClick={()=>setSelected({kind:'services',key:row.code,row})}>Edit {row.provider_name} ({row.category})</button></td></tr>)}</tbody></table></div></section>
    <LocalityConfiguration api={api} data={query.data} reload={query.reload}/>
  </QueryState></>
}

function LocalityConfiguration({api,data,reload}) {
  const [editing,setEditing]=useState(null),[removing,setRemoving]=useState(null),[region,setRegion]=useState('')
  const action=useAction()
  const rows=(data?.localities ?? []).filter(l=>!region || (region==='__unassigned' ? !l.destination_region : l.destination_region===region))
  return <section className="panel form-panel"><h2>Delivery areas / localities</h2>
    <p className="hint">New areas are learned from successful requests under their selected state / region. Editing or deleting a suggestion does not change saved requests. A deleted area can be added again by a later submission.</p>
    <Feedback {...action}/>
    <Field label="Filter areas by state / region"><select value={region} onChange={e=>setRegion(e.target.value)}><option value="">All regions</option><option value="__unassigned">Unassigned workbook areas</option>{data?.regions.map(r=><option key={r.name}>{r.name}</option>)}</select></Field>
    <button type="button" className="secondary" disabled={action.busy} onClick={()=>{setRemoving(null);setEditing({name:'',destination_region:region==='__unassigned'?'':region})}}>Add delivery area</button>
    {editing&&<LocalityEditor key={editing.id ?? 'new'} api={api} row={editing} regions={data?.regions ?? []} onClose={()=>setEditing(null)} onSaved={()=>{setEditing(null);reload()}}/>}
    {removing&&<div className="history-entry"><p>Delete <strong>{removing.name}</strong> from {removing.destination_region ?? 'unassigned'} suggestions? Existing requests will keep their recorded area. A later submission can add it again.</p><button type="button" className="secondary" disabled={action.busy} onClick={()=>setRemoving(null)}>Keep area</button> <button type="button" className="primary" disabled={action.busy} onClick={()=>action.run(async()=>{await api.request(`/config/business-details/localities/${removing.id}`,{method:'DELETE'});setRemoving(null);reload()})}>Confirm delete area</button></div>}
    <div className="table-wrap"><table><thead><tr><th>Area / locality</th><th>State / region</th><th>Action</th></tr></thead><tbody>{rows.map(row=><tr key={row.id}><td>{row.name}</td><td>{row.destination_region ?? 'Unassigned — select a region when editing'}</td><td><button type="button" className="text-button" disabled={action.busy} onClick={()=>{setRemoving(null);setEditing(row)}}>Edit {row.name}</button> <button type="button" className="text-button" disabled={action.busy} onClick={()=>{setEditing(null);setRemoving(row)}}>Delete {row.name}</button></td></tr>)}</tbody></table></div>
    {!rows.length&&<p>No areas saved for this selection. Add one here, or submit a request with a new area.</p>}
  </section>
}

function LocalityEditor({api,row,regions,onClose,onSaved}) {
  const action=useAction()
  return <form className="history-entry" onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);action.run(async()=>{
    await api.request(`/config/business-details/localities${row.id?'/'+row.id:''}`,{method:row.id?'PUT':'POST',body:{name:f.get('name'),destination_region:f.get('destination_region')}});onSaved()
  })}}><h3>{row.id?'Edit delivery area':'Add delivery area'}</h3><Feedback {...action}/><div className="form-grid">
    <Field label="Area / locality *"><input name="name" required maxLength={100} defaultValue={row.name}/></Field>
    <Field label="State / region *"><select name="destination_region" required defaultValue={row.destination_region ?? ''}><option value="">Choose a region</option>{regions.map(r=><option key={r.name}>{r.name}</option>)}</select></Field>
    </div><button type="button" className="secondary" disabled={action.busy} onClick={onClose}>Cancel area edit</button> <button className="primary" disabled={action.busy}>Save delivery area</button></form>
}

function BusinessEditor({api,selected,data,onSaved,onClose}) {
  const action=useAction(),{kind,key,row}=selected,region=kind==='regions'
  const title=key ? `Edit ${region?row.name:row.provider_name}` : region?'Add destination region':'Add transport option'
  return <form className="panel form-panel" onSubmit={e=>{e.preventDefault();const f=new FormData(e.currentTarget);const body=region ? {name:f.get('name'),delivery_zone:f.get('delivery_zone'),requires_country:f.get('requires_country')==='on',is_active:f.get('is_active')==='on'} : {provider_name:f.get('provider_name'),category:f.get('category'),company_name:f.get('company_name')||null,is_active:f.get('is_active')==='on'};action.run(async()=>{await api.request(`/config/business-details/${kind}${key?'/'+encodeURIComponent(key):''}`,{method:key?'PUT':'POST',body});onSaved()})}}><h2>{title}</h2><p className="hint">Changes apply to future selections and request corrections. Previously recorded delivery details are preserved.</p><Feedback {...action}/><div className="form-grid">{(region ? [['name','Region name',100],['delivery_zone','Delivery zone',100]] : [['provider_name','Provider name',150],['category','Service category',100],['company_name','Company name',200]]).map(([name,label,max])=><Field key={name} label={`${label}${name==='company_name'?' (optional)':' *'}`}><input name={name} autoFocus={name==='name'||name==='provider_name'} required={name!=='company_name'} maxLength={max} defaultValue={row[name] ?? ''} list={name==='delivery_zone'?'configuration-zones':name==='category'?'configuration-categories':undefined}/></Field>)}</div>
    <datalist id="configuration-zones">{[...new Set((data?.regions ?? []).map(r=>r.delivery_zone))].map(z=><option key={z} value={z}/>)}</datalist><datalist id="configuration-categories">{[...new Set((data?.services ?? []).map(s=>s.category))].map(c=><option key={c} value={c}/>)}</datalist>
    {region&&<label className="check-label"><input type="checkbox" name="requires_country" defaultChecked={row.requires_country}/>Require destination country (international deliveries)</label>}
    <label className="check-label"><input type="checkbox" name="is_active" defaultChecked={row.is_active}/>Enabled for new submissions</label><div className="form-footer"><button type="button" className="secondary" disabled={action.busy} onClick={onClose}>Cancel</button><button className="primary" disabled={action.busy}>Save business detail</button></div></form>
}

export function PackageEditor({rows,onChange}) {
  function edit(index,key,value) { onChange(rows.map((r,i)=>i===index ? {...r,[key]:value} : r)) }
  return <fieldset className="conditions"><legend>Packaging details</legend><p className="hint">One row for identical packages. Quantity multiplies the gross weight per package. Use separate rows for different sizes or weights. Dimensions are in cm; weights are in kg.</p>
    {rows.map((row,index)=><div className="package-row" key={index}><h3>Package type {index+1}</h3><div className="form-grid three">
      <Field label={`Package ${index+1} unit *`}><select value={row.unit} onChange={e=>edit(index,'unit',e.target.value)}><option value="BX">BX — Box</option><option value="PL">PL — Pallet</option><option value="CTN">CTN — Carton</option></select></Field>
      <Field label={`Package ${index+1} quantity *`}><input type="number" min="1" max="1000000" step="1" required value={row.quantity} onChange={e=>edit(index,'quantity',e.target.value)}/></Field>
      <Field label={`Package ${index+1} gross weight (kg) *`}><input type="number" min="0.01" max="99999999.99" step="0.01" required value={row.gross_weight_kg} onChange={e=>edit(index,'gross_weight_kg',e.target.value)}/></Field>
      {['length','width','height'].map(key=><Field key={key} label={`Package ${index+1} ${key} (cm)`}><input type="number" min="0.01" max="999999.99" step="0.01" value={row[`${key}_cm`] ?? ''} onChange={e=>edit(index,`${key}_cm`,e.target.value)}/></Field>)}
      <Field label={`Package ${index+1} net weight (kg)`} hint="Goods only, excluding packaging."><input type="number" min="0" max={row.gross_weight_kg || '99999999.99'} step="0.01" value={row.net_weight_kg ?? ''} onChange={e=>edit(index,'net_weight_kg',e.target.value)}/></Field>
    </div><button className="text-button" type="button" onClick={()=>onChange(rows.filter((_,i)=>i!==index))}>Remove package type {index+1}</button></div>)}
    <button type="button" className="secondary compact" disabled={rows.length>=50} onClick={()=>onChange([...rows,{unit:'BX',quantity:'1',gross_weight_kg:''}])}>Add package type</button>
    <input type="hidden" name="packages_json" value={JSON.stringify(rows)}/>
    {!rows.length && <p className="hint">Logistics must add and save at least one package type before approving.</p>}
  </fieldset>
}

export function PackageSummary({request}) {
  return <>
    <p>Requester’s estimated shipment weight: <strong>{request.shipment_weight_kg} kg</strong></p>
    {!request.packages?.length && <p className="hint">Packaging details are awaiting Logistics review.</p>}
    {(request.destination_region || request.delivery_locality) && <p>Destination: {[request.delivery_locality,request.destination_region,request.destination_country].filter(Boolean).join(', ')}</p>}
    {request.transport_service_snapshot && <p>Preferred transport: {request.transport_service_snapshot.category} · {request.transport_service_snapshot.provider_name} (subject to Logistics confirmation)</p>}
    {request.packages?.length>0 && <div className="table-wrap"><table><thead><tr><th>Unit</th><th>Qty</th><th>Dimensions / package (cm)</th><th>Gross / package</th><th>Net / package</th><th>Total gross</th></tr></thead><tbody>{request.packages.map((p,i)=><tr key={i}><td>{p.unit}</td><td>{p.quantity}</td><td>{p.length_cm ? `${p.length_cm} × ${p.width_cm} × ${p.height_cm}` : 'Not provided'}</td><td>{p.gross_weight_kg} kg</td><td>{p.net_weight_kg==null ? 'Not provided' : `${p.net_weight_kg} kg`}</td><td>{Math.round(p.quantity*p.gross_weight_kg*100)/100} kg</td></tr>)}</tbody></table></div>}
  </>
}
