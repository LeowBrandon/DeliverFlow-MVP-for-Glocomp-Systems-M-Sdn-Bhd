import {purchaseOrderText} from './purchaseOrders.js';
import { randomBytes } from 'node:crypto';
import { resolveLink } from './podLinks.js';
import {podViewForSchedule,podViewForStaff} from './podSubmission.js';
import {mountPodForm} from '../../../shared/podForm.js';
import {readFileSync} from 'node:fs';
const podStyles=readFileSync(new URL('../../../shared/pod-form.css',import.meta.url),'utf8');

const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

const shell = (nonce, body, title, session=false) => `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#007c93">
<title>${escape(title)} — DeliverFlow</title>
<link rel="manifest" href="${session?'/api/driver/manifest.webmanifest':'/pod/app.webmanifest'}">
<link rel="apple-touch-icon" href="/pod/icon-192.png">
<style nonce="${nonce}">body{background:#f6f6f6;margin:0;padding:16px}${podStyles}</style></head>
<body><main class="pod-form">${body}</main></body></html>`;

export async function renderPodPage(pool, secret, {nonce=randomBytes(18).toString('base64'),demo=false,session=null,scheduleId=null,staff=null}={}) {
  const sessionView=staff?await podViewForStaff(pool,scheduleId,staff):session?await podViewForSchedule(pool,scheduleId,session):null;
  const link = sessionView?{schedule_id:scheduleId}:await resolveLink(pool, secret);
  if (!link) return {status: 410, html: shell(nonce,
    `<h1>Link not available</h1><p class="sub">This delivery link has expired, was already used, or has been revoked.</p>
     <p class="note">Please contact the logistics team for a new link.</p>`, 'Link not available')};

  const d = sessionView?.delivery ?? (await pool.query(`SELECT s.id AS schedule_id,s.status, s.scheduled_start, s.scheduled_end,
      coalesce(v.plate_number,s.provider_name) AS plate_number, r.id AS request_id, r.so_number, r.po_number, r.po_numbers, r.customer_name, r.delivery_address, r.delivery_zone,
      r.customer_contact_name, r.customer_contact_phone, r.requirements,
      r.project_details,r.shipment_size,coalesce(b.weight_kg,r.shipment_weight_kg) AS shipment_weight_kg,b.batch_number,b.do_number,b.packages
    FROM delivery_schedules s
    JOIN delivery_requests r ON r.id=s.delivery_request_id
    LEFT JOIN vehicles v ON v.id=s.vehicle_id
    LEFT JOIN delivery_batches b ON b.id=s.batch_id
    WHERE s.id=$1`, [link.schedule_id])).rows[0];
  const reasons = (await pool.query('SELECT id,label,requires_remarks FROM delivery_failure_reasons WHERE is_active=TRUE ORDER BY sort_order,id')).rows;
  const pending=(await pool.query('SELECT id,media_kind,byte_size FROM pod_photos WHERE schedule_id=$1 AND pod_submission_id IS NULL ORDER BY id',[link.schedule_id])).rows;
  const initial=pending.map(m=>({id:m.id,kind:m.media_kind,name:m.media_kind+' #'+m.id,size:Number(m.byte_size),preview:(session||staff)&&m.media_kind==='PHOTO'?(staff?'/api/schedules/'+scheduleId+'/carrier-pod':'/api/driver/deliveries/'+scheduleId)+'/media/'+m.id:null}));
  if((session||staff)&&!['PLANNED','IN_PROGRESS'].includes(d.status)) return {status:200,html:shell(nonce,`<h1>Delivery ${escape(d.schedule_id)}</h1><p>${escape(d.status)} — this attempt is closed.</p><p>Customer: ${escape(d.customer_name)}</p><p>SO: ${escape(d.so_number??'Not recorded')} · PO: ${escape(purchaseOrderText(d))} · DO: ${escape(d.do_number??'Not recorded')}</p><p>${escape(d.delivery_address)}</p><p>Submitted evidence remains in the delivery history.</p><a href="/api/driver/app">Back to my deliveries</a>`,'Delivery history',true)};
  const when = d.scheduled_start ? new Date(d.scheduled_start).toLocaleString('en-MY', {timeZone:'Asia/Kuala_Lumpur', dateStyle:'medium', timeStyle:'short'}) : '—';
  const markup=`
    <h1>Delivery ${escape(d.schedule_id)}</h1>
    <p class="sub">Confirm this delivery, or record why it could not be completed.</p>${session?'<p><a href="/api/driver/app">Back to my deliveries</a></p>':''}
    <div id="msg" class="msg" role="alert"></div>
    <h2>Delivery details</h2>
    <dl>
      <dt>Request</dt><dd>DF-${escape(String(d.request_id).padStart(4,'0'))}</dd>
      <dt>SO Number</dt><dd>${escape(d.so_number ?? 'Not recorded (legacy)')}</dd>
      <dt>Glocomp Purchase Order No.</dt><dd>${escape(purchaseOrderText(d))}</dd>
      <dt>DO Number</dt><dd>${escape(d.do_number ?? 'Not recorded (legacy)')}</dd>
      ${d.batch_number?`<dt>Delivery batch</dt><dd>${escape(d.batch_number)}</dd><dt>This batch packages</dt><dd>${escape(d.packages.map(p=>p.quantity+' × '+p.unit).join(', '))}</dd>`:''}
      <dt>Customer</dt><dd>${escape(d.customer_name)}</dd>
      <dt>Address</dt><dd>${escape(d.delivery_address)}</dd>
      ${d.delivery_zone ? `<dt>Zone</dt><dd>${escape(d.delivery_zone)}</dd>` : ''}
      ${d.project_details?`<dt>Event / site</dt><dd>${escape(d.project_details.site_name)}</dd><dt>Site access window (MYT)</dt><dd>${escape(new Date(d.project_details.access_start).toLocaleString('en-MY',{timeZone:'Asia/Kuala_Lumpur'}))} – ${escape(new Date(d.project_details.access_end).toLocaleString('en-MY',{timeZone:'Asia/Kuala_Lumpur'}))}</dd>`:''}
      ${d.customer_contact_name ? `<dt>Contact</dt><dd>${escape(d.customer_contact_name)}</dd>` : ''}
      ${d.customer_contact_phone ? `<dt>Phone</dt><dd>${escape(d.customer_contact_phone)}</dd>` : ''}
      <dt>Vehicle</dt><dd>${escape(d.plate_number)}</dd>
      <dt>Scheduled</dt><dd>${escape(when)}</dd>
      ${d.shipment_weight_kg ? `<dt>Weight</dt><dd>${escape(d.shipment_weight_kg)} kg</dd>` : ''}
      ${d.requirements ? `<dt>Instructions</dt><dd>${escape(d.requirements)}</dd>` : ''}
    </dl>
    <h2>Evidence</h2>
    <label>Attach photo or video
      <input id="file" type="file" accept="image/jpeg,image/png,video/mp4" multiple>
    </label>
    <label>Take a photo (JPEG or PNG)
      <input id="camera" type="file" accept="image/jpeg,image/png" capture="environment">
    </label>
    <label>Record a video (MP4)
      <input id="videos" type="file" accept="video/mp4" capture="environment">
    </label>
    <ul class="media" id="media"></ul>
    <p class="note">At least one photo is required to complete delivery. Up to 5 photos (10 MB each) and 2 videos (50 MB each). Remove an incorrect file before submitting. Internet connection required.</p>
    <h2>Confirm</h2>
    <label>Received by
      <input id="recipient" type="text" maxlength="150" placeholder="Name of person who received it">
    </label>
    <button id="complete" type="button">Delivery completed</button>
    <h2>Or record a problem</h2>
    <label>Reason
      <select id="reason"><option value="">Choose a reason…</option>
        ${reasons.map(r => `<option value="${r.id}">${escape(r.label)}</option>`).join('')}
      </select>
    </label>
    <label>Remarks
      <textarea id="remarks" rows="3" maxlength="2000" placeholder="What happened?"></textarea>
    </label>
    <button id="fail" type="button" class="alt">Cannot complete this delivery</button>
    <p class="note" id="geo">Location: not captured.</p>
`;
  const config={PATH:staff?'/api/schedules/'+scheduleId+'/carrier-pod':session?'/api/driver/deliveries/'+scheduleId:'/api/pod/'+secret,SESSION_MODE:Boolean(session||staff),AUTH_HEADERS:session?{'X-Requested-With':'driver-app'}:{},initial,batchDelivery:Boolean(d.batch_number),demoReturn:demo?'<p class="note"><a href="/demo">Back to demo roles</a> · Synthetic test delivery</p>':'',serviceWorker:!staff};
  const configJson=JSON.stringify(config).replaceAll('<','\\u003c');
  const bootstrap=staff?'':`<script nonce="${nonce}">${!session?"const PATH='/api/pod/';":''}(${mountPodForm.toString()})(document.querySelector('main'),${configJson});</script>`;
  return {status:200,html:shell(nonce,markup+bootstrap,`Delivery ${d.schedule_id}`,Boolean(session)),markup,config};
}
