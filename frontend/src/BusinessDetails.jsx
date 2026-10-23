import { Field, Feedback,PageHeading,QueryState } from './components'
import { useQuery,useAction } from './hooks'
import { useState } from 'react'

export function DestinationDetails({api,initial}) {
  const query=useQuery(api,'/business-details')
  return <DestinationForm key={initial.destination_region ?? 'new'} query={query} initial={initial}/>
}

function DestinationForm({query,initial}) {
  const [region,setRegion]=useState(initial.destination_region ?? '')
  const mapping=query.data?.regions.find(r=>r.name===region)
  return <><Feedback error={query.error}/><div className="form-grid">
    <Field label="Destination state / region"><select name="destination_region" value={region} onChange={e=>setRegion(e.target.value)}><option value="">Choose a region, or enter the zone below</option>{query.data?.regions.map(r=><option key={r.name}>{r.name}</option>)}</select></Field>
    <Field label="Delivery zone *" hint={region ? 'Mapped from Glocomp’s destination-region list.' : 'Use the zone agreed with Logistics for an existing or unmapped destination.'}>{region ? <input key="mapped-zone" name="delivery_zone" value={mapping?.delivery_zone ?? initial.delivery_zone ?? ''} readOnly required/> : <input key="manual-zone" name="delivery_zone" required defaultValue={initial.delivery_zone ?? ''} maxLength={100} list="business-zones"/>}</Field><datalist id="business-zones">{[...new Set((query.data?.regions ?? []).map(r=>r.delivery_zone))].map(z=><option key={z} value={z}/>)}</datalist>
    {region==='International' && <Field label="Destination country *"><input name="destination_country" required maxLength={100} defaultValue={initial.destination_country ?? ''}/></Field>}
    <Field label="Delivery area / locality" hint="Area suggestions do not change the region’s zone."><input name="delivery_locality" list="business-localities" maxLength={100} defaultValue={initial.delivery_locality ?? ''}/></Field><datalist id="business-localities">{query.data?.localities.map(l=><option key={l.name} value={l.name}/>)}</datalist>
    <Field label="Preferred transport option" hint="A preference for Logistics review. This does not book an external carrier."><select key={query.data?'loaded':'loading'} name="transport_service_code" defaultValue={initial.transport_service_code ?? ''}><option value="">Logistics to decide</option>{[...new Set((query.data?.services ?? []).map(s=>s.category))].map(category=><optgroup key={category} label={category}>{query.data.services.filter(s=>s.category===category).map(s=><option key={s.code} value={s.code}>{s.provider_name}</option>)}</optgroup>)}</select></Field>
  </div></>
}

export function BusinessConfiguration({api}) {
  const query=useQuery(api,'/config/business-details'),[selected,setSelected]=useState(null)
  return <><PageHeading eyebrow="MANAGEMENT" title="Business details">Maintain destination-zone mappings and preferred transport options. Changes apply to new submissions and corrections.</PageHeading><QueryState query={query}>
    {selected && <BusinessEditor key={`${selected.kind}:${selected.key}`} api={api} selected={selected} onSaved={()=>{setSelected(null);query.reload()}} onClose={()=>setSelected(null)}/>}
    <section className="panel form-panel"><h2>Destination regions</h2><div className="table-wrap"><table><thead><tr><th>Region</th><th>Zone</th><th>Status</th><th>Action</th></tr></thead><tbody>{query.data?.regions.map(row=><tr key={row.name}><td>{row.name}</td><td>{row.delivery_zone}</td><td>{row.is_active?'Active':'Disabled'}</td><td><button className="text-button" onClick={()=>setSelected({kind:'regions',key:row.name,row})}>Edit {row.name}</button></td></tr>)}</tbody></table></div></section>
    <section className="panel form-panel"><h2>Transport options</h2><div className="table-wrap"><table><thead><tr><th>Category</th><th>Provider</th><th>Company</th><th>Status</th><th>Action</th></tr></thead><tbody>{query.data?.services.map(row=><tr key={row.code}><td>{row.category}</td><td>{row.provider_name}</td><td>{row.company_name ?? 'Not specified'}</td><td>{row.is_active?'Active':'Disabled'}</td><td><button className="text-button" onClick={()=>setSelected({kind:'services',key:row.code,row})}>Edit {row.code}</button></td></tr>)}</tbody></table></div></section>
  </QueryState></>
}

function BusinessEditor({api,selected,onSaved,onClose}) {
  const action=useAction(),{kind,key,row}=selected,region=kind==='regions'
  return <form className="panel form-panel" onSubmit={e=>{e.preventDefault();const data=new FormData(e.currentTarget);const body=region ? {delivery_zone:data.get('delivery_zone'),is_active:data.get('is_active')==='on'} : {provider_name:data.get('provider_name'),category:data.get('category'),company_name:data.get('company_name')||null,is_active:data.get('is_active')==='on'};action.run(async()=>{await api.request(`/config/business-details/${kind}/${encodeURIComponent(key)}`,{method:'PUT',body});onSaved()})}}><h2>Edit {key}</h2><Feedback {...action}/><div className="form-grid">{(region ? [['delivery_zone','Delivery zone',100]] : [['provider_name','Provider name',150],['category','Service category',100],['company_name','Company name',200]]).map(([name,title,max])=><Field key={name} label={title}><input name={name} required={name!=='company_name'} maxLength={max} defaultValue={row[name] ?? ''}/></Field>)}</div><label className="check-label"><input type="checkbox" name="is_active" defaultChecked={row.is_active}/>Enabled for new submissions</label><div className="form-footer"><button type="button" className="secondary" onClick={onClose}>Cancel</button><button className="primary" disabled={action.busy}>Save business detail</button></div></form>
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
