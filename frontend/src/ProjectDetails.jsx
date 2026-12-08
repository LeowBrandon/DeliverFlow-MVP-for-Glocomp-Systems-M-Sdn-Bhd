import {Field} from './components'
import {timeLabel} from './model'

const myt=value=>value?new Date(+new Date(value)+8*3600000).toISOString().slice(0,16):''
export function ProjectFields({initial={}}) {
  const p=initial.project_details??{}
  return <><div className="section-heading divided"><span className="section-number">03</span><div><h2>Project / event site</h2><p>Provide the permitted site-access window. Times are Malaysia time; Logistics confirms the actual arrangements.</p></div></div>
    <div className="form-grid"><Field label="Event / site name *" wide><input name="project_site_name" required maxLength={200} defaultValue={p.site_name??''} placeholder="e.g. Customer warehouse / exhibition venue"/></Field>
      <Field label="Access allowed from (MYT) *"><input name="project_access_start" type="datetime-local" required defaultValue={myt(p.access_start)}/></Field>
      <Field label="Access allowed until (MYT) *"><input name="project_access_end" type="datetime-local" required defaultValue={myt(p.access_end)}/></Field>
      <Field label="Requested manpower (optional)" hint="Number of people requested; Logistics confirms actual staffing. Leave blank if unknown."><input name="requested_manpower" type="number" min="0" max="9999" step="1" defaultValue={p.requested_manpower??''}/></Field>
      <Field label="Requested equipment (optional)" hint="Describe what is needed. This does not reserve equipment."><textarea name="requested_equipment" rows={2} maxLength={1000} defaultValue={p.requested_equipment??''} placeholder="e.g. Tail lift, trolley, pallet jack"/></Field>
    </div><p className="hint">The Site PIC name and phone are entered under Customer & destination above. Site-specific permit deadlines and driver vetting remain subject to Logistics review.</p></>
}
export function ProjectSummary({request}) {
  if(request.delivery_type!=='PROJECT')return null
  const p=request.project_details
  return <section className="panel form-panel"><h2>Project / event site</h2>{p?<dl className="detail-list"><div><dt>Event / site</dt><dd>{p.site_name}</dd></div><div><dt>Permitted access window (MYT)</dt><dd>{timeLabel(p.access_start)} – {timeLabel(p.access_end)}</dd></div><div><dt>Site PIC</dt><dd>{request.customer_contact_name??'Not recorded'} · {request.customer_contact_phone??'Not recorded'}</dd></div><div><dt>Requested manpower</dt><dd>{p.requested_manpower??'Not specified'}</dd></div><div><dt>Requested equipment</dt><dd className="preserve-lines">{p.requested_equipment??'Not specified'}</dd></div></dl>:<p>Site details were not recorded for this legacy request. They are required when submitting a new Project request or correcting this one.</p>}</section>
}
