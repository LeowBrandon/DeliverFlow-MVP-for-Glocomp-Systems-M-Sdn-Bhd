import {useState} from 'react'
import {useAction,useQuery} from './hooks'
import {Feedback,Field,QueryState,Refresh,Empty} from './components'
import {timeLabel,malaysiaDate,purchaseOrderText,label} from './model'
import {reportValue} from './managementReportModel'

const rm=value=>reportValue({unit:'RM',value})
export function QuotationQueue({api,user,onOpen}) {
 return <section className="panel form-panel quotation-panel"><h2>Outsourcing quotations awaiting approval</h2><p>Review the provider, price, delivery scope and any attachments. Quotation approval does not replace the delivery request's approvals or reserve transport.</p><QuoteList api={api} user={user} onOpen={onOpen}/></section>
}
export default function OutsourcingQuotes({api,user,request,draft,batchId}) {
 const [revision,setRevision]=useState(0),[openQuoteId,setOpenQuoteId]=useState(null)
 const latest=useQuery(api,draft?.details.transport_mode==='OUTSOURCED'?`/outsourcing-quotes?request_id=${request.id}&allocation_id=${draft.id}&limit=1`:null)
 return <section className="quotation-panel"><h3>Outsourcing quotation & Management approval</h3><p>Every new outsourced booking requires an unexpired Management-approved quotation for this saved plan. A used quotation cannot book another attempt. Project / Event own-fleet costs have their own Management approval section.</p>
  {user.role==='LOGISTICS'&&draft?.details.transport_mode==='OUTSOURCED'&&<QueryState query={latest}>{latest.data&&<QuoteForm key={`${draft.id}:${draft.version}:${latest.data.quotes[0]?.id??'none'}`} api={api} request={request} draft={draft} latestId={latest.data.quotes[0]?.id??null} onSubmitted={id=>{setOpenQuoteId(id);setRevision(v=>v+1);latest.reload()}}/>}</QueryState>}
  {!draft&&<p className="hint">Save an outsourced allocation draft first to submit a quotation. Earlier booking quotations remain in the history below.</p>}
  {user.role!=='LOGISTICS'&&<p className="hint">Logistics submits the quotation and confirms the booking. Only Management may approve or reject the quotation; Admin cannot bypass this step.</p>}
  <QuoteList key={revision} api={api} user={user} requestId={request.id} batchId={batchId} forceOpenId={openQuoteId} onRefresh={latest.reload}/>
 </section>
}
function QuoteForm({api,request,draft,latestId,onSubmitted}) {
 const action=useAction()
 async function submit(e) {e.preventDefault();const data=new FormData(e.currentTarget);await action.run(async()=>{const saved=await api.request(`/requests/${request.id}/outsourcing-quotes`,{method:'POST',body:{allocation_id:draft.id,allocation_version:draft.version,expected_quote_id:latestId,amount_rm:data.get('amount'),quotation_reference:data.get('reference'),valid_until:data.get('until'),notes:data.get('notes')}});onSubmitted(saved.id)})}
 return <form className="quotation-form" onSubmit={submit}><h4>Submit a quotation</h4><p className="hint">Save allocation changes above first. This quotation covers the saved plan, not unsaved form edits. A new submission replaces any unused pending/approved quotation on that allocation; earlier records remain in history.</p><Feedback {...action}/><div className="form-grid">
  <Field label="Quoted amount (RM) *"><input name="amount" type="number" min="0" max="9999999999.99" step="0.01" required disabled={action.busy}/></Field>
  <Field label="Valid until (MYT) *" hint="Valid through the end of this Malaysia calendar day for accepting a new booking."><input name="until" type="date" min={malaysiaDate()} required disabled={action.busy}/></Field>
  <Field label="Supplier quotation reference (optional)"><input name="reference" maxLength={150} disabled={action.busy}/></Field>
  <Field label="Quotation notes (optional)"><textarea name="notes" rows={2} maxLength={1000} disabled={action.busy} placeholder="e.g. Quote received by WhatsApp; included manpower and equipment"/></Field>
 </div><button className="secondary" disabled={action.busy}>Submit for Management approval</button><p className="hint">Attachments are optional. Open the submitted quotation to add PDF/JPG/PNG files while it is pending. Approved quotations cannot be edited.</p></form>
}
function QuoteList({api,user,requestId,batchId,forceOpenId,onOpen,onRefresh}) {
 const [cursors,setCursors]=useState([''])
 const params=new URLSearchParams({limit:'20',...(requestId?{request_id:requestId}:{}),...(batchId?{batch_id:batchId}:{}),...(cursors.at(-1)?{after:cursors.at(-1)}:{})})
 const query=useQuery(api,'/outsourcing-quotes?'+params),data=query.data
 return <><div className="allocation-actions"><Refresh onClick={()=>{query.reload();onRefresh?.()}} disabled={query.loading}/></div><QueryState query={query}>{data&&!data.quotes.length?<Empty title={requestId?'No quotation recorded':'No pending quotations'}/>:data?.quotes.map(q=><QuoteCard key={q.id} api={api} user={user} quote={q} forceOpen={q.id===forceOpenId} onChanged={query.reload} onOpen={onOpen}/>)}</QueryState>
  <div className="allocation-actions"><button className="text-button" disabled={query.loading||cursors.length===1} onClick={()=>setCursors(c=>c.slice(0,-1))}>Previous quotations</button><button className="text-button" disabled={query.loading||!data?.next_after} onClick={()=>setCursors(c=>[...c,data.next_after])}>Next quotations</button></div>
 </>
}
function QuoteCard({api,user,quote,forceOpen,onChanged,onOpen}) {
 const [open,setOpen]=useState(forceOpen)
 return <details open={open} className="history-entry" onToggle={e=>setOpen(e.currentTarget.open)}><summary>Quotation #{quote.id} · {quote.provider_name} · {rm(quote.amount_rm)} · {label(quote.status)}{quote.expired?' · Expired':''}</summary>
  <p>DF-{quote.delivery_request_id.padStart(4,'0')} · {quote.customer_name} · DO {quote.do_number??'Not recorded (legacy)'} · Valid until {quote.valid_until} MYT</p>{onOpen&&<button className="text-button" onClick={()=>onOpen(quote.delivery_request_id)}>Open delivery request</button>}
  {open&&<QuoteReview api={api} user={user} quoteId={quote.id} onChanged={onChanged}/>}
 </details>
}
function QuoteReview({api,user,quoteId,onChanged}) {
 const query=useQuery(api,`/outsourcing-quotes/${quoteId}`),action=useAction(),q=query.data
 async function decide(e){e.preventDefault();const decision=e.nativeEvent.submitter?.value??'APPROVED',remarks=new FormData(e.currentTarget).get('remarks');await action.run(async()=>{if(decision==='REJECTED'&&!remarks.trim())throw Error('Enter a reason for rejecting this quotation.');await api.request(`/outsourcing-quotes/${quoteId}/decision`,{method:'POST',body:{decision,remarks,expected_revision:q.revision}});query.reload();onChanged()})}
 async function download(file){await action.run(async()=>{const blob=await api.quotationFile(quoteId,file.id),url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=`quotation-${quoteId}-${file.id}.${file.mime_type==='application/pdf'?'pdf':file.mime_type==='image/png'?'png':'jpg'}`;a.click();setTimeout(()=>URL.revokeObjectURL(url),1000)})}
 async function upload(e){e.preventDefault();const form=e.currentTarget,file=new FormData(form).get('file');await action.run(async()=>{await api.uploadQuotationFile(quoteId,q.revision,file);form.reset();query.reload()})}
 const scope=q?.scope_snapshot,request=scope?.request,plan=scope?.plan
 return <QueryState query={query}>{q&&<div className="quotation-review"><Feedback {...action}/><h4>{scope.provider.provider_name} · {rm(q.amount_rm)}</h4><p>Quoted scope · SO {request.so_number??'Not recorded'} · PO {purchaseOrderText(request)} · DO {scope.batch?.do_number??'Not recorded (legacy)'}</p>
  <p>{request.customer_name} · {request.delivery_address}<br/>{[request.destination_region,request.destination_country,request.delivery_zone].filter(Boolean).join(' · ')}<br/>Requested {scope.batch?.weight_kg??request.shipment_weight_kg??'Unknown'} kg · {request.delivery_type==='PROJECT'?'Project / Event':'Normal delivery'}<br/>Start {timeLabel(plan.scheduled_start)} · Work end {timeLabel(plan.work_end)} · Arrival {timeLabel(plan.confirmed_arrival)}<br/>Return buffer {plan.buffer_minutes??0} min · Manpower {plan.manpower_count??'Not confirmed'}<br/>Equipment: {plan.equipment_notes??'Not recorded'}<br/>Outsourcing reason: {plan.outsourcing_reason_category??'Not recorded'} · {plan.outsourcing_reason??'Not recorded'}</p>
  <p>Packages: {(scope.batch?.packages??request.packages??[]).map(p=>`${p.quantity} × ${p.unit}${p.length_cm?` · ${p.length_cm} × ${p.width_cm} × ${p.height_cm} cm`:''}`).join('; ')||'Not recorded'}<br/>Priority / urgency: {label(request.priority)} / {label(request.urgency)}</p>{request.project_details&&<p>Site: {request.project_details.site_name}<br/>Site access: {timeLabel(request.project_details.access_start)} – {timeLabel(request.project_details.access_end)}</p>}{request.requirements&&<p className="preserve-lines">Instructions: {request.requirements}</p>}
  <p>Source reference: {q.quotation_reference??'Not supplied'} · Valid until {q.valid_until} MYT<br/>Submitted by {q.creator_name} · {timeLabel(q.created_at)}{q.previous_quote_id&&<><br/>Replaces quotation #{q.previous_quote_id}</>}</p>{q.notes&&<p className="preserve-lines">{q.notes}</p>}
  {q.status==='USED'?<p className="info-strip">Booked as schedule #{q.used_schedule_id}. This quotation cannot be reused.</p>:q.expired?<p className="alert">Expired. Logistics must submit a new quotation before booking.</p>:!q.current_scope_matches?<p className="alert">This quotation no longer matches the current saved allocation or approval requirements. A new quotation is required.</p>:q.usable?<p className="info-strip">Management-approved quotation matches the saved plan. Logistics may confirm once all other booking checks pass.</p>:null}
  {q.decider_name&&<p>{q.status==='REJECTED'?'Rejected':'Approved'} by {q.decider_name} · {timeLabel(q.decided_at)}{q.decision_remarks&&<><br/>{q.decision_remarks}</>}</p>}
  <h4>Quotation attachments (optional)</h4>{!q.files.length&&<p>No attachment supplied.</p>}{q.files.map(file=><div className="history-entry" key={file.id}><p>{file.original_filename} · {(file.byte_size/1024/1024).toFixed(2)} MB · {file.uploader_name} · {timeLabel(file.created_at)}</p><button className="text-button" disabled={action.busy} onClick={()=>download(file)}>Download</button>{user.role==='LOGISTICS'&&q.status==='PENDING'&&<button className="text-button" disabled={action.busy} onClick={()=>action.run(async()=>{await api.request(`/outsourcing-quotes/${quoteId}/files/${file.id}`,{method:'DELETE',body:{expected_revision:q.revision}});query.reload()})}>Remove pending attachment</button>}</div>)}
  {user.role==='LOGISTICS'&&q.status==='PENDING'&&!q.expired&&q.current_scope_matches&&<form onSubmit={upload} className="quotation-file-form"><Field label="Add optional quotation file" hint="PDF/JPG/PNG, 10 MB each, up to five files. Files cannot change after a decision."><input name="file" type="file" accept=".pdf,.jpg,.jpeg,.png" required disabled={action.busy}/></Field><button className="secondary" disabled={action.busy||q.files.length>=5}>Upload attachment</button></form>}
  {user.role==='MANAGEMENT'&&q.status==='PENDING'&&<form onSubmit={decide} className="quotation-decision"><Field label="Decision remarks / rejection reason"><textarea name="remarks" rows={2} maxLength={1000} disabled={action.busy}/></Field><div className="allocation-actions"><button className="primary" value="APPROVED" disabled={action.busy||q.expired||!q.current_scope_matches||String(user.id)===q.created_by}>Approve quotation</button><button className="danger" value="REJECTED" disabled={action.busy}>Reject quotation</button></div><p className="hint">Approve only the price and saved scope shown above. This does not approve the delivery request or book transport.</p></form>}
  <Refresh onClick={query.reload} disabled={query.loading||action.busy}/>
 </div>}</QueryState>
}
