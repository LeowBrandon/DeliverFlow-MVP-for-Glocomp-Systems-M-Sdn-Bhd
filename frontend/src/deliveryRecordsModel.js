export const emptyRecordFilters={q:'',approval_status:'',delivery_type:'',progress:'',pod_status:'',transport_mode:'',zone:'',date_type:'REQUESTED',from:'',to:'',driver:'',vehicle:'',provider:''}
export const recordDateNames={REQUESTED:'Requested delivery date',SCHEDULED:'Scheduled start date',POD:'POD submitted date'}
export const recordProgressNames={NOT_SCHEDULED:'Not scheduled',SCHEDULED:'Scheduled',PARTIALLY_COMPLETED:'Partially completed',COMPLETED:'Fully completed'}
export const recordPodNames={NOT_SUBMITTED:'No POD submitted',COMPLETED:'Completion submitted',FAILED:'Failed attempt submitted'}
export function recordQuery(filters,operational=false) {
 const params=new URLSearchParams()
 for(const key of Object.keys(emptyRecordFilters)) {
  if(['driver','vehicle','provider'].includes(key)&&!operational)continue
  const value=String(filters[key]??'').trim();if(value)params.set(key,value)
 }
 return params.toString()
}
