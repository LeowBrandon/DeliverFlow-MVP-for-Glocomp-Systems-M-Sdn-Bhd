import {useEffect,useState} from 'react'
import {useQuery} from './hooks'
import {PageHeading,Field,Feedback} from './components'

const fields={reference_number:'Document reference *',so_number:'Sales Order number',po_number:'Purchase Order number',customer_name:'Customer / supplier company *',delivery_address:'Delivery address',document_date:'Document date',amount_rm:'Recorded amount (RM)'}
export default function ScannedDocuments({api}) {
 const list=useQuery(api,'/documents'),[selected,setSelected]=useState(''),[file,setFile]=useState(null),[type,setType]=useState('DO')
 const doc=useQuery(api,selected?'/documents/'+selected:null)
 const [error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false)
 const [origin,setOrigin]=useState('synthetic')
 const [review,setReview]=useState(null),[model,setModel]=useState(''),[confirmed,setConfirmed]=useState(false),[source,setSource]=useState('')
 useEffect(()=>{if(doc.data?.status!=='processing')return;const timer=setInterval(doc.reload,2000);return ()=>clearInterval(timer)},[doc.data?.status,doc.reload])
 useEffect(()=>{let active=true,url='';if(!selected)return
  api.documentFile(selected).then(blob=>{url=URL.createObjectURL(blob);if(active)setSource({id:selected,url});else URL.revokeObjectURL(url)}).catch(failure=>{if(active)setError(failure.message)})
  return()=>{active=false;if(url)URL.revokeObjectURL(url)}
 },[api,selected])
 async function upload(event) {event.preventDefault();setBusy(true);setError('');setNotice('');try{const r=await api.uploadDocument(file,type,origin);setSelected(r.id);setReview(null);setModel('');setConfirmed(false);list.reload()}catch(failure){setError(failure.message)}finally{setBusy(false)}}
 async function save(event) {event.preventDefault();setBusy(true);setError('');try{await api.request('/documents/'+selected+'/review',{method:'POST',body:{model_id:model,fields:review,confirmed}});setNotice('Reviewed form saved. Only confirmed fields can contribute to report summaries.');doc.reload();list.reload()}catch(failure){setError(failure.message)}finally{setBusy(false)}}
 return <div><PageHeading eyebrow="DOCUMENTS" title="Scanned forms">Read paper DO, SO and PO forms, compare two readings and confirm the information before it enters report summaries.</PageHeading>
  <Feedback error={error||list.error||doc.error} notice={notice}/>
  <form className="panel form-panel" onSubmit={upload}><h2>Upload a scanned form</h2><Field label="Form type"><select value={type} onChange={e=>setType(e.target.value)}><option value="DO">Delivery Order</option><option value="SO">Sales Order</option><option value="PO">Purchase Order</option></select></Field>
   <Field label="Evaluation source"><select value={origin} onChange={e=>setOrigin(e.target.value)}><option value="synthetic">Synthetic test form</option><option value="client_sample">Client sample for review</option><option value="unknown">Unknown / exclude from client evidence</option></select></Field>
   <Field label="PNG, JPEG or PDF *"><input type="file" accept="image/png,image/jpeg,application/pdf" required onChange={e=>setFile(e.target.files[0])}/></Field><p className="hint">Up to 10 MB and five pages. Both OCR readers extract page-one headers; the full original remains available for review. Product tables, serial attachments and handwriting need manual checking.</p><button disabled={busy||!file}>Read and compare</button>
  </form>
  <section className="panel form-panel"><h2>Saved forms</h2>{list.data?.documents?.map(item=><button key={item.id} className="secondary" onClick={()=>{setSelected(item.id);setReview(null);setModel('');setConfirmed(false)}}>{item.file_name} · {item.status}</button>)}{!list.loading&&!list.data?.documents?.length&&<p>No scanned forms yet.</p>}</section>
  {doc.data&&<section className="panel form-panel"><h2>{doc.data.file_name}</h2><p role="status">{doc.data.status==='processing'?'Reading both OCR options…':doc.data.error_message||doc.data.status}</p>
   {source?.id===selected&&<details><summary>View original form</summary><a href={source.url} target="_blank" rel="noopener">Open source in a new tab</a>{doc.data.mime_type==='application/pdf'?<iframe title="Original scanned form" src={source.url} style={{width:'100%',height:500}}/>:<img src={source.url} alt="Original scanned form" style={{maxWidth:'100%',maxHeight:700}}/>}</details>}
   <div className="report-comparison-grid">{doc.data.extraction?.results?.map(result=><article className="panel form-panel" key={result.model_id}><h3>{result.label}</h3><p className="hint">({result.technical_name}) · {result.elapsed_s} s</p><p>Synthetic fixture field agreement: {result.synthetic_validation?.field_exact_match_pct??'Not measured'}% ({result.synthetic_validation?.correct_fields??0}/{result.synthetic_validation?.total_fields??0} fields). Client-form accuracy: not measured.</p><details><summary>Recognition diagnostics</summary><p>Recognition score: {result.recognizer_score_pct??'Unavailable'}{result.recognizer_score_pct!=null?'%':''}</p><p className="hint">{result.score_note}</p></details><dl>{Object.entries(result.fields).map(([key,value])=><div key={key}><dt>{fields[key]?.replace(' *','')}</dt><dd>{value||'Not read — check original'}</dd></div>)}</dl><button className="secondary" onClick={()=>{setReview(result.fields);setModel(result.model_id);setConfirmed(false)}}>Review this reading</button></article>)}</div>
   {review&&<form onSubmit={save}><h3>Check and correct the extracted header fields</h3><p className="hint">Saved form records do not create or approve delivery requests. Dated, human-reviewed forms are counted separately in management reports.</p>{Object.entries(fields).map(([key,label])=><Field key={key} label={label}><input type={key==='document_date'?'date':'text'} required={['reference_number','customer_name'].includes(key)} maxLength={500} value={review[key]} onChange={e=>{setReview({...review,[key]:e.target.value});setConfirmed(false)}}/></Field>)}<label><input type="checkbox" checked={confirmed} required onChange={e=>setConfirmed(e.target.checked)}/> I compared these fields with the source and corrected any errors.</label><button disabled={busy||!confirmed}>Save confirmed form</button></form>}
   {doc.data.status==='reviewed'&&<p className="info-strip">Confirmed form stored. Changes require another recorded review.</p>}
  </section>}
 </div>
}
