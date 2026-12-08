import {useEffect,useState} from 'react'
import {useAction,useQuery} from './hooks'
import {Empty,Feedback,QueryState} from './components'
import {timeLabel} from './model'

export default function PodMedia({api,schedule}) {
  const [open,setOpen]=useState(false)
  return <details className="panel-padding" onToggle={e=>setOpen(e.currentTarget.open)}><summary>POD photos / videos · Schedule #{schedule.id}</summary>{open && <MediaList api={api} schedule={schedule}/>}</details>
}
function MediaList({api,schedule}) {
  const query=useQuery(api,`/schedules/${schedule.id}/media`)
  return <QueryState query={query}>{!query.data?.length?<Empty title="No POD media">Uploaded files will appear here.</Empty>:query.data.map(item=><MediaItem key={item.id} api={api} item={item}/>)}</QueryState>
}
function MediaItem({api,item}) {
  const action=useAction(),[preview,setPreview]=useState('')
  useEffect(()=>()=>{if(preview) URL.revokeObjectURL(preview)},[preview])
  async function view() { await action.run(async()=>setPreview(URL.createObjectURL(await api.media(`/pod-media/${item.id}`)))) }
  return <div className="pod-media-item"><p>{item.media_kind==='VIDEO'?'Video':'Photo'} #{item.id} · {(item.byte_size/1024/1024).toFixed(2)} MB · {item.pod_submission_id?`Attached to POD #${item.pod_submission_id}`:'Awaiting submission'}</p>{item.uploader_name&&<p className="hint">Uploaded by {item.uploader_name} · {timeLabel(item.created_at)}</p>}<Feedback {...action}/>{preview?<>{item.media_kind==='VIDEO'?<video src={preview} controls preload="metadata" className="pod-preview"/>:<img src={preview} alt={`POD photo ${item.id}`} className="pod-preview"/>}<button className="text-button" onClick={()=>setPreview('')}>Close preview</button></>:<button className="text-button" disabled={action.busy} onClick={view}>{action.busy?'Loading…':'View media'}</button>}</div>
}
