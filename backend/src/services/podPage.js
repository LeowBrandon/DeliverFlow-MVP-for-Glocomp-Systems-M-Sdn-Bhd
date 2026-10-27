import { randomBytes } from 'node:crypto';
import { resolveLink } from './podLinks.js';
import {podViewForSchedule} from './podSubmission.js';

const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

const shell = (nonce, body, title, session=false) => `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#007c93">
<title>${escape(title)} — DeliverFlow</title>
<link rel="manifest" href="${session?'/api/driver/manifest.webmanifest':'/pod/app.webmanifest'}">
<link rel="apple-touch-icon" href="/pod/icon-192.png">
<style nonce="${nonce}">
  *{box-sizing:border-box}
  body{font:16px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f6f6f6;color:#404040;margin:0;padding:16px}
  main{max-width:560px;margin:0 auto;background:#fff;border-radius:12px;padding:20px;box-shadow:0 1px 3px rgba(0,0,0,.08)}
  h1{font-size:20px;color:#262626;margin:0 0 4px}
  h2{font-size:14px;color:#007c93;margin:26px 0 8px;text-transform:uppercase;letter-spacing:.04em}
  .sub{color:#767676;font-size:14px;margin:0 0 18px}
  dl{margin:0;display:grid;grid-template-columns:40% 1fr;gap:8px 12px}
  dt{color:#767676;font-size:14px} dd{margin:0;font-weight:600;color:#262626;word-break:break-word}
  label{display:block;margin:14px 0;font-size:14px;color:#767676}
  input,select,textarea,button{font:inherit;width:100%;padding:12px;border-radius:8px;border:1px solid #bbb;margin-top:6px;background:#fff;color:#262626}
  button{background:#007c93;color:#fff;border:0;cursor:pointer;font-weight:600;margin-top:8px}
  button:disabled{opacity:.55;cursor:default}
  button.alt{background:#fff;color:#c8102e;border:1px solid #e0b4bb}
  .note{font-size:13px;color:#767676;margin:10px 0 0}
  .msg{border-radius:8px;padding:12px;margin:16px 0;font-size:14px;display:none}
  .ok{background:#e6f4ea;color:#1c6b32} .err{background:#fdeaea;color:#a3111f}
  ul.media{list-style:none;padding:0;margin:8px 0 0}
  ul.media li{font-size:14px;color:#404040;padding:8px 0;border-bottom:1px solid #eee;display:flex;align-items:center;gap:12px;flex-wrap:wrap}
  ul.media img{width:64px;height:64px;object-fit:cover;border-radius:6px}
  .filename{flex:1;overflow-wrap:anywhere;min-width:100px}
  button.rm{width:auto;margin:0;padding:10px 12px;background:#fff;color:#c8102e;border:1px solid #e0b4bb}
  .done{text-align:center;padding:24px 0} .tick{font-size:44px;line-height:1}
</style></head>
<body><main>${body}</main></body></html>`;

export async function renderPodPage(pool, secret, {nonce=randomBytes(18).toString('base64'),demo=false,session=null,scheduleId=null}={}) {
  const sessionView=session?await podViewForSchedule(pool,scheduleId,session):null;
  const link = sessionView?{schedule_id:scheduleId}:await resolveLink(pool, secret);
  if (!link) return {status: 410, html: shell(nonce,
    `<h1>Link not available</h1><p class="sub">This delivery link has expired, was already used, or has been revoked.</p>
     <p class="note">Please contact the logistics team for a new link.</p>`, 'Link not available')};

  const d = sessionView?.delivery ?? (await pool.query(`SELECT s.id AS schedule_id,s.status, s.scheduled_start, s.scheduled_end,
      coalesce(v.plate_number,s.provider_name) AS plate_number, r.id AS request_id, r.so_number, r.po_number, r.customer_name, r.delivery_address, r.delivery_zone,
      r.customer_contact_name, r.customer_contact_phone, r.requirements,
      r.shipment_size,coalesce(b.weight_kg,r.shipment_weight_kg) AS shipment_weight_kg,b.batch_number,b.do_number,b.packages
    FROM delivery_schedules s
    JOIN delivery_requests r ON r.id=s.delivery_request_id
    LEFT JOIN vehicles v ON v.id=s.vehicle_id
    LEFT JOIN delivery_batches b ON b.id=s.batch_id
    WHERE s.id=$1`, [link.schedule_id])).rows[0];
  const reasons = (await pool.query('SELECT id,label,requires_remarks FROM delivery_failure_reasons WHERE is_active=TRUE ORDER BY sort_order,id')).rows;
  const pending=(await pool.query('SELECT id,media_kind,byte_size FROM pod_photos WHERE schedule_id=$1 AND pod_submission_id IS NULL ORDER BY id',[link.schedule_id])).rows;
  const initial=pending.map(m=>({id:m.id,kind:m.media_kind,name:m.media_kind+' #'+m.id,size:Number(m.byte_size),preview:session&&m.media_kind==='PHOTO'?'/api/driver/deliveries/'+scheduleId+'/media/'+m.id:null}));
  if(session&&!['PLANNED','IN_PROGRESS'].includes(d.status)) return {status:200,html:shell(nonce,`<h1>Delivery ${escape(d.schedule_id)}</h1><p>${escape(d.status)} — this attempt is closed.</p><p>Customer: ${escape(d.customer_name)}</p><p>SO: ${escape(d.so_number??'Not recorded')} · PO: ${escape(d.po_number??'Not provided')} · DO: ${escape(d.do_number??'Not recorded')}</p><p>${escape(d.delivery_address)}</p><p>Submitted evidence remains in the delivery history.</p><a href="/api/driver/app">Back to my deliveries</a>`,'Delivery history',true)};
  const when = d.scheduled_start ? new Date(d.scheduled_start).toLocaleString('en-MY', {timeZone:'Asia/Kuala_Lumpur', dateStyle:'medium', timeStyle:'short'}) : '—';
  return {status: 200, html: shell(nonce, `
    <h1>Delivery ${escape(d.schedule_id)}</h1>
    <p class="sub">Confirm this delivery, or record why it could not be completed.</p>${session?'<p><a href="/api/driver/app">Back to my deliveries</a></p>':''}
    <div id="msg" class="msg" role="alert"></div>
    <h2>Delivery details</h2>
    <dl>
      <dt>Request</dt><dd>DF-${escape(String(d.request_id).padStart(4,'0'))}</dd>
      <dt>SO Number</dt><dd>${escape(d.so_number ?? 'Not recorded (legacy)')}</dd>
      <dt>PO Number</dt><dd>${escape(d.po_number ?? 'Not provided')}</dd>
      <dt>DO Number</dt><dd>${escape(d.do_number ?? 'Not recorded (legacy)')}</dd>
      ${d.batch_number?`<dt>Delivery batch</dt><dd>${escape(d.batch_number)}</dd><dt>This batch packages</dt><dd>${escape(d.packages.map(p=>p.quantity+' × '+p.unit).join(', '))}</dd>`:''}
      <dt>Customer</dt><dd>${escape(d.customer_name)}</dd>
      <dt>Address</dt><dd>${escape(d.delivery_address)}</dd>
      ${d.delivery_zone ? `<dt>Zone</dt><dd>${escape(d.delivery_zone)}</dd>` : ''}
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
    <script nonce="${nonce}">
      const batchDelivery=${JSON.stringify(Boolean(d.batch_number))};
      ${session?'const PATH='+JSON.stringify('/api/driver/deliveries/'+scheduleId)+';':"const PATH='/api/pod/'+"+JSON.stringify(secret)+';'}
      const SESSION_MODE=${JSON.stringify(Boolean(session))},AUTH_HEADERS=SESSION_MODE?{'X-Requested-With':'driver-app'}:{};
      const demoReturn=${JSON.stringify(demo?'<p class="note"><a href="/demo">Back to demo roles</a> · Synthetic test delivery</p>':'')};
      if(demoReturn) document.querySelector('main').insertAdjacentHTML('beforeend',demoReturn);
      const msg=document.getElementById('msg'),media=document.getElementById('media');
      const notify=(text,ok)=>{msg.className='msg '+(ok?'ok':'err');msg.textContent=text;msg.style.display='block';msg.scrollIntoView({block:'nearest'})};
      const items=${JSON.stringify(initial)};
      let position=null,pendingUploads=0,submitting=false;
      const sync=()=>{
        const busy=pendingUploads>0||submitting;
        for(const id of ['complete','fail','file','camera','videos']) document.getElementById(id).disabled=busy;
        for(const button of media.querySelectorAll('button')) button.disabled=busy;
      };
      const render=()=>{
        media.replaceChildren();
        for(const item of items){
          const li=document.createElement('li');
          if(item.preview){const img=document.createElement('img');img.src=item.preview;img.alt='Uploaded photo preview';li.appendChild(img);}
          const label=document.createElement('span');label.className='filename';label.textContent=item.name+' — '+(item.size/1024/1024).toFixed(1)+' MB uploaded';li.appendChild(label);
          const button=document.createElement('button');button.type='button';button.className='rm';button.textContent='Remove';
          button.onclick=async()=>{
            if(submitting||pendingUploads) return;
            pendingUploads++;sync();
            try{
              const r=await fetch(PATH+(SESSION_MODE?'/media/':'/photos/')+item.id,{method:'DELETE',headers:AUTH_HEADERS}),data=await r.json();
              if(!r.ok) throw Error(data.error||'Could not remove file');
              if(item.preview) URL.revokeObjectURL(item.preview);
              items.splice(items.indexOf(item),1);render();notify('File removed.',true);
            }catch(e){notify(e.message,false);}finally{pendingUploads--;sync();}
          };
          li.appendChild(button);media.appendChild(li);
        }
      };
      render();sync();
      if(navigator.geolocation){navigator.geolocation.getCurrentPosition(
        p=>{position=p.coords;document.getElementById('geo').textContent='Location captured (accuracy '+Math.round(p.coords.accuracy)+' m).'},
        ()=>{document.getElementById('geo').textContent='Location not available — you can still submit.';},{timeout:8000});}
      async function upload(input){
        if(submitting||pendingUploads) return;
        const selected=Array.from(input.files);
        pendingUploads++;
        sync();
        for(const f of selected){
          notify('Uploading '+f.name+'… Please wait.',true);
          try{
            const r=await fetch(PATH+(SESSION_MODE?'/media':f.type.startsWith('video')?'/videos':'/photos'),{method:'POST',headers:{...AUTH_HEADERS,'Content-Type':'application/octet-stream'},body:f});
            const data=await r.json();
            if(!r.ok) throw Error(data.error||'Upload failed');
            items.push({id:data.id,kind:data.media_kind,name:f.name,size:data.byte_size,preview:data.media_kind==='PHOTO'?URL.createObjectURL(f):null});
            render();sync();notify('Uploaded. Check your attachment before submitting.',true);
          }catch(e){notify(e.message,false);}
        }
        input.value='';
        pendingUploads--;
        sync();
      }
      document.getElementById('file').onchange=e=>upload(e.target);
      document.getElementById('camera').onchange=e=>upload(e.target);
      document.getElementById('videos').onchange=e=>upload(e.target);
      window.addEventListener('pagehide',()=>{for(const item of items) if(item.preview) URL.revokeObjectURL(item.preview);});
      if('serviceWorker' in navigator) navigator.serviceWorker.register(SESSION_MODE?'/api/driver/sw.js':'/pod/sw.js',{scope:SESSION_MODE?'/api/driver/':'/pod/'}).catch(()=>{});
      const send=async(payload,button)=>{
        if(pendingUploads||submitting) return notify('Wait for file operations to finish.',false);
        if(payload.outcome==='COMPLETED'&&!items.some(item=>item.kind==='PHOTO'))return notify('Upload at least one POD photo before completing this delivery.',false);
        if(!window.confirm(payload.outcome==='COMPLETED'?'Confirm delivery completed? Check the order and attachments. This closes the delivery link.':'Record a failed delivery? This closes the delivery link.')) return;
        submitting=true;sync();notify('Sending…',true);
        try{
          const r=await fetch(PATH+'/submit',{method:'POST',headers:{...AUTH_HEADERS,'Content-Type':'application/json'},body:JSON.stringify(payload)});
          const data=await r.json();
          if(!r.ok) throw Error(data.error||'Submission failed');
          document.querySelector('main').innerHTML='<div class="done"><div class="tick">'+(payload.outcome==='COMPLETED'?'✅':'📝')+'</div><h1>'+(payload.outcome==='COMPLETED'?'Delivery confirmed':'Problem recorded')+'</h1><p class="sub">'+(payload.outcome==='COMPLETED'?(batchDelivery?'Thank you. This delivery batch is complete. Other batches may still be outstanding.':'Thank you. The delivery is marked complete.'):'The logistics team will arrange a retry.')+'</p></div>'+demoReturn;
        }catch(e){submitting=false;sync();notify(e.message,false);}
      };
      const gps=()=>({latitude:position?Number(position.latitude.toFixed(6)):null,longitude:position?Number(position.longitude.toFixed(6)):null,gps_accuracy_m:position?Number(position.accuracy.toFixed(2)):null});
      document.getElementById('complete').onclick=e=>send({outcome:'COMPLETED',recipient_name:document.getElementById('recipient').value||null,...gps()},e.currentTarget);
      document.getElementById('fail').onclick=e=>{
        const id=document.getElementById('reason').value;
        if(!id) return notify('Choose a reason for the failed attempt.',false);
        send({outcome:'CANCELLED',failure_reason_id:Number(id),notes:document.getElementById('remarks').value||null,...gps()},e.currentTarget);
      };
    </script>`, `Delivery ${d.schedule_id}`,Boolean(session))};
}
