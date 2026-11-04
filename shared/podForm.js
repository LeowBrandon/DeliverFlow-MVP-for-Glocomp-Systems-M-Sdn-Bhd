// Shared driver and Logistics POD interactions. Credentials stay in the host transport.
export function mountPodForm(root,{PATH,SESSION_MODE=false,AUTH_HEADERS={},initial=[],batchDelivery=false,demoReturn='',serviceWorker=true},fetcher=fetch,onSubmitted=()=>{}) {
      if(demoReturn)root.insertAdjacentHTML('beforeend',demoReturn);
      const msg=root.querySelector('#msg'),media=root.querySelector('#media');
      const notify=(text,ok)=>{if(!active)return;msg.className='msg '+(ok?'ok':'err');msg.textContent=text;msg.style.display='block';msg.scrollIntoView({block:'nearest'})};
      const items=initial.map(item=>({...item}));
      let position=null,pendingUploads=0,submitting=false,active=true;
      const sync=()=>{
        if(!active)return;
        const busy=pendingUploads>0||submitting;
        for(const id of ['complete','fail','file','camera','videos']) root.querySelector('#'+id).disabled=busy;
        for(const button of media.querySelectorAll('button')) button.disabled=busy;
      };
      const render=()=>{if(!active)return;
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
              const r=await fetcher(PATH+(SESSION_MODE?'/media/':'/photos/')+item.id,{method:'DELETE',headers:AUTH_HEADERS}),data=await r.json();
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
        p=>{if(!active)return;position=p.coords;root.querySelector('#geo').textContent='Location captured (accuracy '+Math.round(p.coords.accuracy)+' m).'},
        ()=>{if(!active)return;root.querySelector('#geo').textContent='Location not available — you can still submit.';},{timeout:8000});}
      async function upload(input){
        if(submitting||pendingUploads) return;
        const selected=Array.from(input.files);
        pendingUploads++;
        sync();
        for(const f of selected){
          notify('Uploading '+f.name+'… Please wait.',true);
          try{
            const r=await fetcher(PATH+(SESSION_MODE?'/media':f.type.startsWith('video')?'/videos':'/photos'),{method:'POST',headers:{...AUTH_HEADERS,'Content-Type':'application/octet-stream'},body:f});
            const data=await r.json();
            if(!r.ok) throw Error(data.error||'Upload failed');
            if(!active)return;
            items.push({id:data.id,kind:data.media_kind,name:f.name,size:data.byte_size,preview:data.media_kind==='PHOTO'?URL.createObjectURL(f):null});
            render();sync();notify('Uploaded. Check your attachment before submitting.',true);
          }catch(e){notify(e.message,false);}
        }
        input.value='';
        pendingUploads--;
        sync();
      }
      root.querySelector('#file').onchange=e=>upload(e.target);
      root.querySelector('#camera').onchange=e=>upload(e.target);
      root.querySelector('#videos').onchange=e=>upload(e.target);
      const release=()=>{active=false;for(const item of items) if(item.preview?.startsWith('blob:')) URL.revokeObjectURL(item.preview);};
      window.addEventListener('pagehide',release);
      if(serviceWorker&&'serviceWorker' in navigator) navigator.serviceWorker.register(SESSION_MODE?'/api/driver/sw.js':'/pod/sw.js',{scope:SESSION_MODE?'/api/driver/':'/pod/'}).catch(()=>{});
      const send=async(payload)=>{
        if(pendingUploads||submitting) return notify('Wait for file operations to finish.',false);
        if(payload.outcome==='COMPLETED'&&!items.some(item=>item.kind==='PHOTO'))return notify('Upload at least one POD photo before completing this delivery.',false);
        if(!window.confirm(payload.outcome==='COMPLETED'?'Confirm delivery completed? Check the order and attachments. This closes the delivery link.':'Record a failed delivery? This closes the delivery link.')) return;
        submitting=true;sync();notify('Sending…',true);
        try{
          const r=await fetcher(PATH+'/submit',{method:'POST',headers:{...AUTH_HEADERS,'Content-Type':'application/json'},body:JSON.stringify(payload)});
          const data=await r.json();
          if(!r.ok) throw Error(data.error||'Submission failed');
          if(!active)return;
          root.innerHTML='<div class="done"><div class="tick">'+(payload.outcome==='COMPLETED'?'✅':'📝')+'</div><h1>'+(payload.outcome==='COMPLETED'?'Delivery confirmed':'Problem recorded')+'</h1><p class="sub">'+(payload.outcome==='COMPLETED'?(batchDelivery?'Thank you. This delivery batch is complete. Other batches may still be outstanding.':'Thank you. The delivery is marked complete.'):'The logistics team will arrange a retry.')+'</p></div>'+demoReturn;
          release();onSubmitted(data);
        }catch(e){submitting=false;sync();notify(e.message,false);}
      };
      const gps=()=>({latitude:position?Number(position.latitude.toFixed(6)):null,longitude:position?Number(position.longitude.toFixed(6)):null,gps_accuracy_m:position?Number(position.accuracy.toFixed(2)):null});
      root.querySelector('#complete').onclick=()=>send({outcome:'COMPLETED',recipient_name:root.querySelector('#recipient').value||null,...gps()});
      root.querySelector('#fail').onclick=()=>{
        const id=root.querySelector('#reason').value;
        if(!id) return notify('Choose a reason for the failed attempt.',false);
        send({outcome:'CANCELLED',failure_reason_id:Number(id),notes:root.querySelector('#remarks').value||null,...gps()});
      };

 return ()=>{release();window.removeEventListener('pagehide',release);};
}
