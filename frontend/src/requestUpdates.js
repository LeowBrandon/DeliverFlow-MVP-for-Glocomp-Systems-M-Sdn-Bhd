export function amendmentValue(value,field) {
  if(value==null || value==='') return 'Not provided'
  if(field==='project_details')return [value.site_name,`Access: ${new Date(value.access_start).toLocaleString('en-MY',{timeZone:'Asia/Kuala_Lumpur'})} – ${new Date(value.access_end).toLocaleString('en-MY',{timeZone:'Asia/Kuala_Lumpur'})}`,value.requested_manpower==null?null:`Requested manpower: ${value.requested_manpower}`,value.requested_equipment].filter(v=>v!=null).join('\n')
  if(field==='po_numbers')return value.length?value.join('\n'):'Not provided'
  if(field==='delivery_arrangements') return value.map(s=>['Schedule #'+s.schedule_id,new Date(s.scheduled_start).toLocaleString('en-MY',{timeZone:'Asia/Kuala_Lumpur'}),s.status,'Assignment revision '+s.assignment_revision].join(' · ')).join('\n')
  if(field==='delivery_batches') return value.length?value.map(b=>['Batch '+b.batch_number,'DO '+b.do_number,b.weight_kg?b.weight_kg+' kg':null,b.packages?.map(p=>`${p.quantity} × ${p.unit}`).join(', '),b.requested_date,b.scheduled_start?new Date(b.scheduled_start).toLocaleString('en-MY',{timeZone:'Asia/Kuala_Lumpur'}):null,b.status].filter(Boolean).join(' · ')).join('\n'):'No delivery batches'
  if(field==='packages') return value.length ? value.map(p=>[
    `${({BX:'Box',PL:'Pallet',CTN:'Carton'})[p.unit] ?? p.unit} × ${p.quantity}`,
    p.length_cm?`${p.length_cm} × ${p.width_cm} × ${p.height_cm} cm`:null,
    `Gross: ${p.gross_weight_kg} kg / package`,
    p.net_weight_kg==null?null:`Net: ${p.net_weight_kg} kg / package`,
  ].filter(Boolean).join(' · ')).join('\n') : 'No packaging recorded'
  if(field==='preferred_run') return ({MORNING:'10:00 AM',AFTERNOON:'3:00 PM'})[value] ?? String(value)
  return String(value)
}
