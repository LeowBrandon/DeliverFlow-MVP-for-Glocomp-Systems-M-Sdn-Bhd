import { randomBytes } from 'node:crypto';
import { resolveLink } from './podLinks.js';

const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

const shell = (nonce, body, title) => `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#007c93">
<title>${escape(title)} — DeliverFlow</title>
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
  ul.media li{font-size:14px;color:#404040;padding:8px 0;border-bottom:1px solid #eee}
  .done{text-align:center;padding:24px 0} .tick{font-size:44px;line-height:1}
</style></head>
<body><main>${body}</main></body></html>`;

export async function renderPodPage(pool, secret, {nonce=randomBytes(18).toString('base64'),demo=false}={}) {
  const link = await resolveLink(pool, secret);
  if (!link) return {status: 410, html: shell(nonce,
    `<h1>Link not available</h1><p class="sub">This delivery link has expired, was already used, or has been revoked.</p>
     <p class="note">Please contact the logistics team for a new link.</p>`, 'Link not available')};

  const d = (await pool.query(`SELECT s.id AS schedule_id, s.scheduled_start, s.scheduled_end,
      coalesce(v.plate_number,s.provider_name) AS plate_number, r.id AS request_id, r.so_number, r.po_number, r.customer_name, r.delivery_address, r.delivery_zone,
      r.customer_contact_name, r.customer_contact_phone, r.requirements,
      r.shipment_size, r.shipment_weight_kg
    FROM delivery_schedules s
    JOIN delivery_requests r ON r.id=s.delivery_request_id
    LEFT JOIN vehicles v ON v.id=s.vehicle_id
    WHERE s.id=$1`, [link.schedule_id])).rows[0];
  const reasons = (await pool.query('SELECT id,label,requires_remarks FROM delivery_failure_reasons WHERE is_active=TRUE ORDER BY sort_order,id')).rows;
  const when = d.scheduled_start ? new Date(d.scheduled_start).toLocaleString('en-MY', {timeZone:'Asia/Kuala_Lumpur', dateStyle:'medium', timeStyle:'short'}) : '—';
  return {status: 200, html: shell(nonce, `
    <h1>Delivery ${escape(d.schedule_id)}</h1>
    <p class="sub">Confirm this delivery, or record why it could not be completed.</p>
    <div id="msg" class="msg" role="alert"></div>
    <h2>Delivery details</h2>
    <dl>
      <dt>Request</dt><dd>DF-${escape(String(d.request_id).padStart(4,'0'))}</dd>
      <dt>SO Number</dt><dd>${escape(d.so_number ?? 'Not recorded (legacy)')}</dd>
      <dt>PO Number</dt><dd>${escape(d.po_number ?? 'Not provided')}</dd>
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
    <label>Or take a photo now
      <input id="camera" type="file" accept="image/*" capture="environment">
    </label>
    <ul class="media" id="media"></ul>
    <p class="note">Up to 5 photos (10 MB each) and 2 videos (50 MB each).</p>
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
      const PATH='/api/pod/'+${JSON.stringify(secret)};
      const demoReturn=${JSON.stringify(demo?'<p class="note"><a href="/demo">Back to demo roles</a> · Synthetic test delivery</p>':'')};
      if(demoReturn) document.querySelector('main').insertAdjacentHTML('beforeend',demoReturn);
      const msg=document.getElementById('msg'),media=document.getElementById('media');
      const notify=(text,ok)=>{msg.className='msg '+(ok?'ok':'err');msg.textContent=text;msg.style.display='block';msg.scrollIntoView({block:'nearest'})};
      const say=(name,size)=>{const li=document.createElement('li');li.textContent=name+' — '+(size/1024/1024).toFixed(1)+' MB uploaded';li.style.color='#1c6b32';media.appendChild(li)};
      let position=null,pendingUploads=0;
      if(navigator.geolocation){navigator.geolocation.getCurrentPosition(
        p=>{position=p.coords;document.getElementById('geo').textContent='Location captured (accuracy '+Math.round(p.coords.accuracy)+' m).'},
        ()=>{document.getElementById('geo').textContent='Location not available — you can still submit.';},{timeout:8000});}
      async function upload(input){
        pendingUploads++;
        document.getElementById('complete').disabled=true;document.getElementById('fail').disabled=true;
        for(const f of input.files){
          try{
            const r=await fetch(PATH+(f.type.startsWith('video')?'/videos':'/photos'),{method:'POST',headers:{'Content-Type':'application/octet-stream'},body:f});
            const data=await r.json();
            if(!r.ok) throw Error(data.error||'Upload failed');
            say(f.name,data.byte_size);
          }catch(e){notify(e.message,false);}
        }
        input.value='';
        pendingUploads--;
        document.getElementById('complete').disabled=pendingUploads>0;document.getElementById('fail').disabled=pendingUploads>0;
      }
      document.getElementById('file').onchange=e=>upload(e.target);
      document.getElementById('camera').onchange=e=>upload(e.target);
      const send=async(payload,button)=>{
        if(pendingUploads) return notify('Wait for the uploads to finish.',false);
        button.disabled=true;notify('Sending…',true);
        try{
          const r=await fetch(PATH+'/submit',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)});
          const data=await r.json();
          if(!r.ok) throw Error(data.error||'Submission failed');
          document.querySelector('main').innerHTML='<div class="done"><div class="tick">'+(payload.outcome==='COMPLETED'?'✅':'📝')+'</div><h1>'+(payload.outcome==='COMPLETED'?'Delivery confirmed':'Problem recorded')+'</h1><p class="sub">'+(payload.outcome==='COMPLETED'?'Thank you. The delivery is marked complete.':'The logistics team will arrange a retry.')+'</p></div>'+demoReturn;
        }catch(e){notify(e.message,false);button.disabled=false;}
      };
      const gps=()=>({latitude:position?Number(position.latitude.toFixed(6)):null,longitude:position?Number(position.longitude.toFixed(6)):null,gps_accuracy_m:position?Number(position.accuracy.toFixed(2)):null});
      document.getElementById('complete').onclick=e=>send({outcome:'COMPLETED',recipient_name:document.getElementById('recipient').value||null,...gps()},e.currentTarget);
      document.getElementById('fail').onclick=e=>{
        const id=document.getElementById('reason').value;
        if(!id) return notify('Choose a reason for the failed attempt.',false);
        send({outcome:'CANCELLED',failure_reason_id:Number(id),notes:document.getElementById('remarks').value||null,...gps()},e.currentTarget);
      };
    </script>`, `Delivery ${d.schedule_id}`)};
}
