export const outsourcingReasons={VEHICLE_UNAVAILABLE:'Vehicle unavailable',DRIVER_UNAVAILABLE:'Driver unavailable',AREA_DISTANCE:'Area / distance',SPECIAL_REQUIREMENTS:'Special vehicle / equipment',OTHER:'Other'};
export const percent=(n,d)=>d ? Math.round(n*1000/d)/10 : null;

export function outsourcingReport(rows=[]) {
  const valid=rows.filter(r=>r.status!=='CANCELLED' && r.request_status==='APPROVED');
  const outsourced=valid.filter(r=>r.transport_mode==='OUTSOURCED');
  const group=(items,key)=>{
    const counts=new Map();for(const row of items){const name=key(row);counts.set(name,(counts.get(name)??0)+1);}
    return [...counts].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).map(([name,count])=>({name,count,share:percent(count,outsourced.length)}));
  };
  const periods=kind=>{
    const groups=new Map();
    for(const row of valid){let day=row.scheduled_myt.slice(0,10);if(kind==='week'){const d=new Date(day+'T00:00:00Z');d.setUTCDate(d.getUTCDate()-(d.getUTCDay()+6)%7);day=d.toISOString().slice(0,10);}else day=day.slice(0,7);
      const value=groups.get(day)??{period:day,total:0,outsourced:0};value.total++;if(row.transport_mode==='OUTSOURCED')value.outsourced++;groups.set(day,value);}
    return [...groups.values()].sort((a,b)=>a.period.localeCompare(b.period)).map(v=>({...v,rate:percent(v.outsourced,v.total)}));
  };
  return {basis:'Scheduled start date, inclusive, Asia/Kuala_Lumpur. One schedule / delivery attempt = one arrangement; shared trips count each assigned delivery separately.',
    definition:'Outsourced arrangements / all valid arrangements × 100. Only APPROVED requests with non-cancelled schedules count. Draft allocations are excluded. Cancelled / failed attempts are shown separately, not counted again after retry.',
    total:valid.length,internal:valid.length-outsourced.length,outsourced:outsourced.length,rate:percent(outsourced.length,valid.length),
    external_drivers:outsourced.filter(r=>r.external_kind==='DRIVER').length,couriers:outsourced.filter(r=>r.external_kind==='COURIER').length,
    unclassified_type:outsourced.filter(r=>!['DRIVER','COURIER'].includes(r.external_kind)).length,
    cancelled:rows.filter(r=>r.status==='CANCELLED').length,excluded:rows.length-valid.length,
    reasons:group(outsourced,r=>outsourcingReasons[r.reason_category]??'Unclassified / legacy'),
    providers:group(outsourced,r=>r.provider_name??'Not recorded'),regions:group(outsourced,r=>r.destination_region??r.delivery_zone??'Not recorded'),
    weekly:periods('week'),monthly:periods('month'),
    details:rows.map(r=>({...r,reason_label:r.transport_mode==='OUTSOURCED'?(outsourcingReasons[r.reason_category]??'Unclassified / legacy'):'Not applicable',included:r.status!=='CANCELLED'&&r.request_status==='APPROVED'}))};
}
