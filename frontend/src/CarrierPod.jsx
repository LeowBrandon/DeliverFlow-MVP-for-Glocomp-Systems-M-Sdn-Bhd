import {useEffect,useRef,useState} from 'react'
import {useQuery} from './hooks'
import {QueryState} from './components'
import {mountPodForm} from '../../shared/podForm.js'
import '../../shared/pod-form.css'

export default function CarrierPod({api,schedule,batch,onCompleted}) {
  const [open,setOpen]=useState(false)
  return <details className="panel-padding carrier-pod" onToggle={e=>setOpen(e.currentTarget.open)}><summary>Logistics POD · Schedule #{schedule.id}{batch?.do_number&&` · DO ${batch.do_number}`}</summary>
    {open&&(['PLANNED','IN_PROGRESS'].includes(schedule.status)?<SharedPod api={api} schedule={schedule} onCompleted={onCompleted}/>:<p>This attempt is closed. See its outcome and evidence in POD history.</p>)}
  </details>
}
function SharedPod({api,schedule,onCompleted}) {
  const query=useQuery(api,`/schedules/${schedule.id}/carrier-pod/form`),host=useRef(null)
  useEffect(()=>{
    if(!query.data?.markup||!host.current)return
    const root=host.current,urls=[];let active=true,unmount
    const setup=async()=>{
      const config={...query.data.config,initial:query.data.config.initial.map(item=>({...item}))}
      // Bearer credentials stay in the API closure, never in HTML, image URLs or browser storage.
      for(const item of config.initial)if(item.preview){
        try{const blob=await api.media(`/schedules/${schedule.id}/carrier-pod/media/${item.id}`);if(!active)return;item.preview=URL.createObjectURL(blob);urls.push(item.preview)}catch{item.preview=null}
      }
      if(!active)return
      root.innerHTML=query.data.markup
      unmount=mountPodForm(root,config,(url,options)=>api.logisticsPodTransport(schedule.id,url,options),()=>onCompleted())
    }
    setup()
    return ()=>{active=false;unmount?.();urls.forEach(url=>URL.revokeObjectURL(url));root.replaceChildren()}
  },[api,schedule.id,query.data,onCompleted])
  return <QueryState query={query}>{query.data&&!query.data.config?<p>This attempt is closed. Refresh the request to view its history.</p>:<div className="pod-form" ref={host}/>}</QueryState>
}
