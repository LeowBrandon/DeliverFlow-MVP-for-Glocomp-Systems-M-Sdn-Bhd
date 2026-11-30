import {useState} from 'react'
import {useAction,useQuery} from './hooks'
import {Feedback,Field,QueryState} from './components'
import {money} from './model'

const tonnages=['1','3','7.5']

export function FleetEstimateSummary({estimate}) {
  if(!estimate)return null
  const rows=[
    ['Base fee · includes one driver',estimate.base_rm],
    [`Extra addresses · ${estimate.additional_addresses} × RM ${estimate.additional_address_rate_rm}`,estimate.additional_addresses_rm],
    [`Attendants · ${estimate.attendants} × RM ${estimate.attendant_rate_rm}`,estimate.attendants_rm],
    ['Subtotal',estimate.subtotal_rm],
    [`SST ${estimate.sst_percent}%`,estimate.sst_rm],
    ['Estimated total',estimate.total_rm],
  ]
  return <div className="history-entry">
    <h4>Own-fleet estimate · {money(estimate.total_rm)}</h4>
    <p>{estimate.origin} → {estimate.destination} · {estimate.tonnage} tonnes · Rate version {estimate.rate_version} · Effective {estimate.effective_from}</p>
    <dl>{rows.map(([label,value])=><div key={label}><dt>{label}</dt><dd>{money(value)}</dd></div>)}</dl>
    <p className="hint">{estimate.basis} {estimate.limitations}</p>
  </div>
}

export function FleetPricingFields({api,requestId,initial}) {
  const query=useQuery(api,'/fleet-rates'),action=useAction()
  const [enabled,setEnabled]=useState(!!initial)
  const [tonnage,setTonnage]=useState(initial?.tonnage??'1')
  const [addresses,setAddresses]=useState(initial?.additional_addresses??0)
  const [attendants,setAttendants]=useState(initial?.attendants??0)
  const [preview,setPreview]=useState(null)
  function changed(work){work();setPreview(null)}
  return <fieldset className="panel form-panel">
    <legend>Own-fleet trip estimate</legend>
    <label><input type="checkbox" name="fleet_enabled" checked={enabled} disabled={action.busy} onChange={e=>changed(()=>setEnabled(e.target.checked))}/> Estimate this trip using the Subang rate card</label>
    {enabled&&<QueryState query={query}>{query.data&&<>
      <p className="hint">Starting point Subang · RM · Includes one driver. Select the agreed pricing class and check the assigned vehicle's confirmed load capacity. Estimate each vehicle trip once.</p>
      <input type="hidden" name="fleet_rate_version" value={query.data.version}/>
      <div className="form-grid">
        <Field label="Vehicle class (tonnes)"><select name="fleet_tonnage" value={tonnage} disabled={action.busy} onChange={e=>changed(()=>setTonnage(e.target.value))}>{tonnages.map(t=><option key={t}>{t}</option>)}</select></Field>
        <Field label="Additional delivery addresses" hint="The first address is included in the base fee."><input name="fleet_addresses" type="number" required min="0" max="9999" step="1" value={addresses} disabled={action.busy} onChange={e=>changed(()=>setAddresses(e.target.value))}/></Field>
        <Field label="Attendants (people per trip)" hint="Helpers in addition to the included driver."><input name="fleet_attendants" type="number" required min="0" max="9999" step="1" value={attendants} disabled={action.busy} onChange={e=>changed(()=>setAttendants(e.target.value))}/></Field>
      </div>
      <Feedback {...action}/>
      <button className="secondary" type="button" disabled={action.busy} onClick={()=>action.run(async()=>{
        const result=await api.request(`/requests/${requestId}/fleet-estimate`,{method:'POST',body:{
          origin:'Subang',rate_version:query.data.version,tonnage,additional_addresses:Number(addresses),attendants:Number(attendants),
        }})
        setPreview(result)
      })}>Preview estimate</button>
      <FleetEstimateSummary estimate={preview}/>
    </>}</QueryState>}
  </fieldset>
}

function RateCardForm({api,record,onSaved}) {
  const action=useAction(),card=record.card
  const [destinations,setDestinations]=useState(card.destinations)
  async function submit(event) {
    event.preventDefault()
    const form=new FormData(event.currentTarget)
    await action.run(async notice=>{
      const next={...card,is_active:form.has('is_active'),effective_from:form.get('effective_from'),
        additional_address_rm:form.get('additional_address_rm'),attendant_rm:form.get('attendant_rm'),sst_percent:form.get('sst_percent'),
        destinations:destinations.map((_,i)=>({
          name:form.get(`name-${i}`),regions:form.get(`regions-${i}`).split(',').map(s=>s.trim()).filter(Boolean),
          rates:Object.fromEntries(tonnages.map(t=>[t,form.get(`rate-${i}-${t}`)])),
        }))};
      await api.request('/config/fleet-rates',{method:'PUT',body:{version:record.version,card:next}})
      notice('Own-fleet rates saved.');onSaved()
    })
  }
  return <form className="panel form-panel" onSubmit={submit}>
    <h2>Own-fleet rates · Subang departures</h2>
    <p className="hint">RM per vehicle / trip, including one driver. Source {card.source}. Saved allocation estimates retain their original rate breakdown.</p>
    <Feedback {...action}/>
    <label><input type="checkbox" name="is_active" defaultChecked={card.is_active}/> Enabled</label>
    <div className="form-grid">
      <Field label="Effective from"><input name="effective_from" type="date" defaultValue={card.effective_from} required/></Field>
      {[['additional_address_rm','Each extra address (RM)'],['attendant_rm','Each attendant per trip (RM)'],['sst_percent','SST (%)']].map(([key,label])=><Field key={key} label={label}><input type="number" name={key} min="0" max={key==='sst_percent'?'100':'99999999.99'} step="0.01" required defaultValue={card[key]}/></Field>)}
    </div>
    <div className="table-wrap"><table>
      <thead><tr><th>Destination</th><th>Mapped states / regions (comma separated)</th>{tonnages.map(t=><th key={t}>{t} tonnes (RM)</th>)}</tr></thead>
      <tbody>{destinations.map((row,i)=><tr key={i}>
        <td><input name={`name-${i}`} aria-label={`Destination ${i+1}`} required maxLength={100} defaultValue={row.name}/></td>
        <td><input name={`regions-${i}`} aria-label={`Mapped regions ${i+1}`} required defaultValue={row.regions.join(', ')}/></td>
        {tonnages.map(t=><td key={t}><input type="number" name={`rate-${i}-${t}`} aria-label={`${row.name||'New destination'} ${t} tonnes`} min="0" max="99999999.99" step="0.01" required defaultValue={row.rates[t]}/></td>)}
      </tr>)}</tbody>
    </table></div>
    <div className="allocation-actions">
      <button type="button" className="secondary" disabled={destinations.length>=100||action.busy} onClick={()=>setDestinations(rows=>[...rows,{name:'',regions:[],rates:{}}])}>Add destination</button>
      <button className="primary" disabled={action.busy}>{action.busy?'Saving…':'Save own-fleet rates'}</button>
    </div>
  </form>
}

export default function OwnFleetRates({api}) {
  const query=useQuery(api,'/fleet-rates')
  return <QueryState query={query}>{query.data&&<RateCardForm key={query.data.version} api={api} record={query.data} onSaved={query.reload}/>}</QueryState>
}
