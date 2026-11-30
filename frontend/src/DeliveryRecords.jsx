import {useState,useEffect} from 'react'
import {useQuery} from './hooks'
import {Badge,Empty,Field,PageHeading,QueryState,Refresh} from './components'
import {isOperational,label,malaysiaDate,purchaseOrderText,timeLabel,dateLabel} from './model'
import {emptyRecordFilters,recordDateNames,recordProgressNames,recordPodNames,recordQuery} from './deliveryRecordsModel'

export default function DeliveryRecords({api,user,onOpen}) {
 const operational=isOperational(user.role)
 const [draft,setDraft]=useState(emptyRecordFilters),[applied,setApplied]=useState(()=>recordQuery(emptyRecordFilters,operational)),[revision,setRevision]=useState(0),[zones,setZones]=useState([])
 const update=(key,value)=>setDraft(previous=>({...previous,[key]:value}))
 const apply=filters=>{setApplied(recordQuery(filters,operational));setRevision(v=>v+1)}
 const select=(key,title,options)=><Field label={title}><select value={draft[key]} onChange={e=>update(key,e.target.value)}><option value="">All</option>{options.map(([value,name])=><option value={value} key={value}>{name}</option>)}</select></Field>
 return <><PageHeading eyebrow="SHARED RECORDS" title="Delivery records" action={<Refresh onClick={()=>setRevision(v=>v+1)}/>}>Search each delivery / DO and its POD, alongside the overall request progress.</PageHeading>
  <form className="panel form-panel records-filters" onSubmit={e=>{e.preventDefault();apply(draft)}}>
   <div className="form-grid"><Field label="Search orders, customer or destination" wide><input value={draft.q} maxLength={200} onChange={e=>update('q',e.target.value)} placeholder="DF, SO, PO, DO, customer or delivery address"/></Field>
    {select('delivery_type','Delivery type',[['NORMAL','Normal delivery'],['PROJECT','Project / Event']])}
    {select('approval_status','Request approval status',['PENDING','APPROVED','REJECTED','CANCELLED','DRAFT'].map(value=>[value,label(value)]))}
    {select('progress','Overall request delivery progress',Object.entries(recordProgressNames))}
    {select('pod_status','POD situation',Object.entries(recordPodNames))}
    {select('transport_mode','Delivery method',[['INTERNAL','Internal fleet'],['OUTSOURCED','Outsourced']])}
    {select('zone','Delivery zone',zones.map(zone=>[zone,zone]))}
    <Field label="Date to search"><select value={draft.date_type} onChange={e=>update('date_type',e.target.value)}>{Object.entries(recordDateNames).map(([value,name])=><option key={value} value={value}>{name}</option>)}</select></Field>
    <Field label="From"><input type="date" value={draft.from} max={draft.to||undefined} onChange={e=>update('from',e.target.value)}/></Field>
    <Field label="To"><input type="date" value={draft.to} min={draft.from||undefined} onChange={e=>update('to',e.target.value)}/></Field>
   </div>
   {operational&&<details className="records-more"><summary>More filters</summary><div className="form-grid"><Field label="Driver name or ID"><input value={draft.driver} maxLength={100} onChange={e=>update('driver',e.target.value)}/></Field><Field label="Vehicle plate or ID"><input value={draft.vehicle} maxLength={100} onChange={e=>update('vehicle',e.target.value)}/></Field><Field label="Outsourced provider"><input value={draft.provider} maxLength={100} onChange={e=>update('provider',e.target.value)}/></Field></div></details>}
   <p className="hint">All filters apply together. Dates include both ends and use Malaysia time. Requested date is the original request date; scheduled date uses the attempt's start. POD submission time is when the result was recorded, not verified arrival time.</p>
   <div className="form-footer"><button className="primary" type="submit">Apply filters</button><div className="inline-actions"><button className="text-button" type="button" onClick={()=>{const today=malaysiaDate(),next={...draft,from:today,to:today};setDraft(next);apply(next)}}>Today</button><button className="text-button" type="button" onClick={()=>{setDraft(emptyRecordFilters);apply(emptyRecordFilters)}}>Clear filters</button></div></div>
  </form>
  <RecordResults key={`${applied}:${revision}`} api={api} queryString={applied} operational={operational} onOpen={onOpen} onZones={setZones}/>
 </>
}
function RecordResults({api,queryString,operational,onOpen,onZones}) {
 const [cursors,setCursors]=useState([''])
 const cursor=cursors.at(-1),path=`/delivery-records?${queryString}&limit=50${cursor?'&after='+encodeURIComponent(cursor):''}`
 const query=useQuery(api,path),data=query.data
 return <section className="panel"><div className="panel-heading"><div><h2>Delivery / DO results</h2><p>One row per delivery attempt, unscheduled DO or unplanned request. Failed and cancelled history stays visible.</p></div></div>
  <QueryState query={query}>{data&&<RecordPage data={data} operational={operational} onOpen={onOpen} onZones={onZones}/>}</QueryState>
  {data&&<div className="filter-footer"><span>{BigInt(data.total_records).toLocaleString('en-MY')} matching entries · Page {cursors.length} · {data.rows.length} entries shown</span><div className="inline-actions"><button className="secondary compact" disabled={query.loading||cursors.length===1} onClick={()=>setCursors(previous=>previous.slice(0,-1))}>Previous</button><button className="secondary compact" disabled={query.loading||!data.next_after||cursors.includes(data.next_after)} onClick={()=>setCursors(previous=>[...previous,data.next_after])}>Next</button></div></div>}
  <p className="hint panel-padding">POD status records the submitted outcome. It does not certify a signature, company stamp or evidence completeness. Completed POD order references use their saved snapshot.</p>
 </section>
}
function RecordPage({data,operational,onOpen,onZones}) {
 useZones(data.zones,onZones)
 if(!data.rows.length)return <Empty title="No matching delivery records">Change the filters or clear them to see more records.</Empty>
 return <div className="table-wrap record-attempts"><table><thead><tr><th>Request / customer / destination</th><th>SO / PO / DO</th><th>Dates (MYT)</th><th>Request approval / overall progress</th><th>This attempt / POD</th><th>Delivery method{operational?' / resources':''}</th></tr></thead><tbody>{data.rows.map(row=><tr key={row.record_key}>
  <td><button className="record-link" onClick={()=>onOpen(row.request_id)}>DF-{row.request_id.padStart(4,'0')}</button><strong className="cell-note">{row.customer_name}</strong><span className="cell-note">{row.delivery_address}</span><span className="cell-note">{row.delivery_zone??'Zone not recorded'} · {row.delivery_type==='PROJECT'?'Project / Event':'Normal'}</span></td>
  <td>SO: {row.so_number??'Not recorded'}<span className="cell-note">PO: {purchaseOrderText(row)}</span><span className="cell-note">DO: {row.do_number??(row.schedule_id?'Not recorded (legacy)':'Pending')}</span>{row.batch_number!=null&&<span className="cell-note">Batch {row.batch_number}</span>}{row.has_order_snapshot&&<small className="cell-note">POD saved references</small>}{row.pod_id&&!row.has_order_snapshot&&<small className="cell-note">Current request references; not captured with this legacy POD</small>}</td>
  <td><span className="cell-note">Requested: {dateLabel(row.requested_date)}</span>{row.batch_requested_date&&row.batch_requested_date!==row.requested_date&&<span className="cell-note">DO requested: {dateLabel(row.batch_requested_date)}</span>}<span className="cell-note">Scheduled: {row.scheduled_start?timeLabel(row.scheduled_start):'Not scheduled'}</span><span className="cell-note">POD submitted: {row.pod_submitted_at?timeLabel(row.pod_submitted_at):'Not submitted'}</span></td>
  <td><Badge value={row.approval_status}/><span className="cell-note">{recordProgressNames[row.request_progress]}</span></td>
  <td>{row.schedule_id?<>Schedule #{row.schedule_id}<span className="cell-note">{label(row.schedule_status)}</span></>:<span>Not scheduled</span>}<span className="cell-note">{!row.schedule_id?'No delivery attempt yet':recordPodNames[row.pod_status]}</span>{row.pod_id&&<span className="cell-note">POD #{row.pod_id}</span>}</td>
  <td>{row.transport_mode==='INTERNAL'?'Internal fleet':row.transport_mode==='OUTSOURCED'?'Outsourced':'Not assigned'}{operational&&<><span className="cell-note">{row.driver_name??'Driver not recorded'}</span>{row.plate_number&&<span className="cell-note">{row.plate_number}</span>}{row.provider_name&&<span className="cell-note">{row.provider_name}</span>}</>}</td>
 </tr>)}</tbody></table></div>
}

// Keep the backend-supplied zone choices available while changing other filters.
// A component-level effect also prevents a render loop when pagination changes.
function useZones(zones,onZones) {useEffect(()=>{onZones(zones)},[zones,onZones])}
