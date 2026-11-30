import {useEffect,useState} from 'react'
import {useAction,useQuery} from './hooks'
import {Feedback,Field,PageHeading,QueryState,Refresh} from './components'
import {dateLabel,money,purchaseOrderText,timeLabel} from './model'

export default function RequestImport({api,onOpen}) {
  const [file,setFile]=useState(null),[preview,setPreview]=useState(null),[receipt,setReceipt]=useState(null)
  const [now,setNow]=useState(()=>Date.now())
  useEffect(()=>{const timer=setInterval(()=>setNow(Date.now()),10000);return ()=>clearInterval(timer)},[])
  const action=useAction(),history=useQuery(api,'/request-imports')
  function template(format) {
    action.run(async()=>{
      const blob=await api.importTemplate(format),url=URL.createObjectURL(blob),link=document.createElement('a')
      link.href=url;link.download=`deliverflow-request-template.${format}`;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000)
    })
  }
  async function confirm() {
    await action.run(async notice=>{
      try {
        const result=await api.request(`/request-imports/${preview.preview_id}/confirm`,{method:'POST',body:{},timeoutMs:60000})
        setReceipt(result.receipt);setPreview(null);history.reload();notice(result.replayed?'This import was already completed. Its original results are shown below.':'All requests imported. Approval workflows created; resources are not reserved.')
      } catch(error) {if(error.status===409)setPreview(null);throw error}
    })
  }
  return <><PageHeading eyebrow="REQUEST DELIVERY" title="Import delivery requests">One row creates one request under your account. Every row must pass validation before the whole file can be imported.</PageHeading>
    <section className="panel form-panel"><h2>1. Download and fill in the template</h2>
      <p>Use one worksheet or a UTF-8 CSV. Maximum 200 requests and 2 MB. Keep phone numbers and order references as text. Dates use YYYY-MM-DD.</p>
      <div className="inline-actions"><button className="secondary" disabled={action.busy} onClick={()=>template('xlsx')}>Download Excel template</button><button className="secondary" disabled={action.busy} onClick={()=>template('csv')}>Download CSV template</button></div>
      <ul className="import-guidance"><li><strong>import_reference:</strong> a stable reference unique to your account, e.g. WH-2026-0001. Reuse it when retrying the same delivery; use a new reference for an intentional new request.</li><li><strong>glocomp_purchase_orders:</strong> optional supplier POs separated by a semicolon, e.g. PO-A;PO-B.</li><li><strong>delivery_type:</strong> NORMAL or PROJECT. Normal departure is MORNING / AFTERNOON; leave departure blank for Project / Event.</li><li><strong>PROJECT:</strong> contact_name is the required Site PIC. Fill project_site_name, project_access_start and project_access_end. Use YYYY-MM-DD HH:mm for Malaysia time, or an ISO timestamp with timezone. Requested manpower/equipment are optional; Logistics confirms arrangements.</li><li><strong>destination_region:</strong> an active state / region from Business details. The system derives its delivery zone; international destinations require destination_country.</li><li>Fill customer, Deliver To address, phone, SO, requested date and estimated_weight_kg. Logistics still records packaging and reviews priority/urgency.</li></ul>
    </section>
    <section className="panel form-panel"><h2>2. Upload and check the preview</h2><Feedback {...action}/>
      <form onSubmit={e=>{e.preventDefault();action.run(async()=>{setReceipt(null);setPreview(null);const result=await api.previewUpload(file);setPreview(result);history.reload()})}}>
        <Field label="Excel or CSV file *"><input type="file" accept=".xlsx,.csv" required disabled={action.busy} onChange={e=>{setFile(e.target.files[0]??null);setPreview(null);setReceipt(null)}}/></Field>
        <button className="primary" disabled={action.busy||!file}>Preview file</button>
      </form>
      {preview&&<div className="import-preview"><h3>{preview.filename} · {preview.row_count} requests</h3>
        <p className={preview.can_import?'hint':'alert error'}>{preview.can_import?`Every row passed. Review the details and warnings before confirming. Preview expires ${timeLabel(preview.expires_at)}.`:preview.preview_id?'This preview expired. Upload and preview the file again.':'No requests have been created. Correct every error in the file and preview again.'}</p>
        <div className="table-wrap"><table><thead><tr><th>Row / Import reference</th><th>Order references</th><th>Customer / Deliver To</th><th>Delivery</th><th>Estimate / Approval</th><th>Checks</th></tr></thead><tbody>{preview.rows.map(row=><tr key={row.row}>
          <td>{row.row}<small className="cell-note">{row.reference||'Missing reference'}</small></td><td>SO: {row.request?.so_number??'—'}<small className="cell-note">Glocomp PO: {purchaseOrderText(row.request)}</small></td>
          <td>{row.request?.customer_name??'—'}<small className="cell-note">{row.request?.delivery_address}</small></td><td>{row.request?.delivery_type}<small className="cell-note">{row.errors.length?row.request?.requested_date??'—':dateLabel(row.request?.requested_date)} · {row.request?.preferred_run??'Flexible'}</small><small className="cell-note">{row.request?.destination_region} · {row.zone} · {row.request?.shipment_weight_kg??'—'} kg</small></td>
          <td>{row.estimate==null?'—':money(row.estimate)}<small className="cell-note">{row.approval_roles.join(' → ')}</small></td><td>{row.errors.map((message,i)=><p className="import-error" key={`error-${i}`}>{message}</p>)}{row.warnings.map((message,i)=><p key={`warning-${i}`}>Check: {message}</p>)}{!row.errors.length&&!row.warnings.length&&'Passed'}</td>
        </tr>)}</tbody></table></div>
        <h3>3. Confirm the whole import</h3><p>No automatic approval, driver assignment or capacity reservation. If any row fails during confirmation, none of the requests are saved.</p>
        <button className="primary" disabled={action.busy||!preview.can_import||!preview.preview_id||Date.parse(preview.expires_at)<=now} onClick={confirm}>Confirm import of {preview.row_count} requests</button>
      </div>}
      {receipt&&<section className="import-result"><h3>Import results</h3><p>Retrying the same confirmation returns these results without creating more requests.</p><ul>{receipt.map(row=><li key={row.request_id}>Row {row.row} · {row.import_reference} · <button className="text-button" onClick={()=>onOpen(row.request_id)}>{row.request_number}</button> · {row.status}</li>)}</ul></section>}
    </section>
    <section className="panel form-panel"><div className="panel-heading"><h2>Your recent imports</h2><Refresh onClick={history.reload} disabled={history.loading||action.busy}/></div>
      <QueryState query={history}>{history.data&&<><p className="hint">Latest 50 previews/imports for your account.</p>{!history.data.length&&<p>No imports yet.</p>}{history.data.map(batch=><article className="history-entry" key={batch.id}><strong>{batch.filename}</strong> · {batch.row_count} requests · {batch.confirmed_at?'Imported':Date.parse(batch.expires_at)<=now?'Preview expired':'Awaiting confirmation'}<p>{timeLabel(batch.created_at)}</p><button className="text-button" disabled={action.busy} onClick={()=>action.run(async()=>{const data=await api.request(`/request-imports/${batch.id}`);if(data.receipt){setReceipt(data.receipt);setPreview(null)}else{setPreview(data);setReceipt(null)}})}>Open preview / results</button></article>)}</>}</QueryState>
    </section>
  </>
}
