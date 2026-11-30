import { useAction } from './hooks'
import { Feedback, Field } from './components'

export default function ResourceEditor({api,selection,onSaved,onClose}) {
  const {kind,item,mode}=selection,driver=kind==='drivers',status=mode==='status',action=useAction()
  const title=status ? `${item.is_active?'Deactivate':'Reactivate'} ${driver?'driver':'vehicle'}` : `Edit ${driver?'driver':'vehicle'}`
  async function save(e) {
    e.preventDefault()
    const data=new FormData(e.currentTarget)
    await action.run(async()=>{
      const body=status ? {is_active:!item.is_active,reason:data.get('reason').trim()} : driver ?
        {full_name:data.get('full_name').trim(),email:data.get('email').trim(),phone_number:data.get('phone_number').trim()} :
        {plate_number:data.get('plate_number').trim(),vehicle_type:data.get('vehicle_type').trim(),max_load_kg:Number(data.get('max_load_kg'))}
      await api.request(`/config/${kind}/${item.id}${status?'/status':''}`,{method:status?'PATCH':'PUT',body})
      onSaved(`${title}: ${driver?item.full_name:item.plate_number}.`)
    })
  }
  return <form className="panel form-panel" onSubmit={save}><div className="panel-heading flush"><div><h2>{title}</h2><p>{driver?item.full_name:item.plate_number}</p></div><button type="button" className="text-button" onClick={onClose}>Cancel</button></div><Feedback {...action}/>
    {status ? <><p className="hint">{item.is_active ? 'This removes the resource from new assignment choices and preserves its delivery history. Existing planned bookings need resource correction or Management-approved release first.' : 'This makes the resource available for new assignments again.'}{driver && item.is_active && ' Existing driver access tokens will be revoked.'}</p><div className="form-grid"><Field label="Reason *" wide><textarea name="reason" required maxLength={1000} rows={2}/></Field></div></> : <div className="form-grid">{driver ? <><Field label="Driver full name *"><input name="full_name" required maxLength={150} defaultValue={item.full_name}/></Field><Field label="Driver email *"><input name="email" type="email" required maxLength={255} defaultValue={item.email}/></Field><Field label="Driver phone number *" hint="Country code or Malaysian local number."><input name="phone_number" type="tel" required maxLength={30} defaultValue={item.phone_number ?? ''}/></Field></> : <><Field label="Plate number *"><input name="plate_number" required maxLength={30} defaultValue={item.plate_number}/></Field><Field label="Vehicle type *"><input name="vehicle_type" required maxLength={50} defaultValue={item.vehicle_type}/></Field><Field label="Confirmed maximum load (kg) *"><input name="max_load_kg" type="number" required min="0.01" max="99999999.99" step="0.01" defaultValue={item.capacity_confirmed===false ? '' : item.max_load_kg ?? ''}/></Field></>}</div>}
    <div className="form-footer"><span>Changes are recorded in Configuration audit.</span><button className={status && item.is_active?'danger':'primary'} disabled={action.busy}>{action.busy?'Saving…':status?title:'Save changes'}</button></div>
  </form>
}
