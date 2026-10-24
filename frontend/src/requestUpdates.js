export function amendmentValue(value,field) {
  if(value==null || value==='') return 'Not provided'
  if(field==='packages') return value.length ? value.map(p=>[
    `${({BX:'Box',PL:'Pallet',CTN:'Carton'})[p.unit] ?? p.unit} × ${p.quantity}`,
    p.length_cm?`${p.length_cm} × ${p.width_cm} × ${p.height_cm} cm`:null,
    `Gross: ${p.gross_weight_kg} kg / package`,
    p.net_weight_kg==null?null:`Net: ${p.net_weight_kg} kg / package`,
  ].filter(Boolean).join(' · ')).join('\n') : 'No packaging recorded'
  if(field==='preferred_run') return ({MORNING:'10:00 AM',AFTERNOON:'3:00 PM'})[value] ?? String(value)
  return String(value)
}
