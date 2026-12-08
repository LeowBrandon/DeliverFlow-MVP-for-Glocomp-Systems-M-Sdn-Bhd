import test from 'node:test'
import assert from 'node:assert/strict'
import {runInNewContext} from 'node:vm'
import {mountPodForm} from '../../shared/podForm.js'

// Exercise the shared browser controller with independent DOM roots and async
// transports; API integration tests cover the database and media rules.
class Element {
 constructor(){this.children=[];this.style={};this.value='';this.files=[]}
 appendChild(item){this.children.push(item)}
 replaceChildren(){this.children=[]}
 scrollIntoView(){}
 querySelectorAll(tag){return this.children.flatMap(child=>[...(child.tag===tag?[child]:[]),...child.querySelectorAll(tag)])}
}
function setup({session=true,initial=[],uploadResponse=()=>null}={}) {
 const nodes=Object.fromEntries(['msg','media','complete','fail','file','camera','videos','recipient','reason','remarks','geo'].map(key=>[key,new Element()]))
 const root={querySelector:key=>nodes[key.slice(1)],innerHTML:'',insertAdjacentHTML(){}}
 const calls=[],events=new Map(),created=[],revoked=[],prompts=[];let failLocation,resolveUpload,completed,uploads=0,confirm=true
 const fetcher=async(url,options)=>{calls.push({url,options});if(options.method==='DELETE')return Response.json({deleted:true});if(url.endsWith('/submit'))return Response.json({schedule_status:JSON.parse(options.body).outcome});if(resolveUpload)await resolveUpload;return uploadResponse(options.body)??Response.json({id:++uploads,media_kind:options.body.type.startsWith('video')?'VIDEO':'PHOTO',byte_size:options.body.size},{status:201})}
 const ctx={fetch:fetcher,document:{createElement:tag=>Object.assign(new Element(),{tag})},window:{confirm:message=>{prompts.push(message);return confirm},addEventListener:(name,fn)=>events.set(name,fn),removeEventListener:name=>events.delete(name)},navigator:{geolocation:{getCurrentPosition:(_,failure)=>{failLocation=failure}}},URL:{createObjectURL:file=>{const url='blob:'+file.name;created.push(url);return url},revokeObjectURL:url=>revoked.push(url)}}
 const mount=runInNewContext('('+mountPodForm.toString()+')',ctx)
 const cleanup=mount(root,{PATH:session?'/api/schedules/7/carrier-pod':'/api/pod/secret',SESSION_MODE:session,initial,serviceWorker:false},fetcher,data=>{completed=data})
 return {root,nodes,calls,cleanup,created,revoked,prompts,failLocation:()=>failLocation(),get completed(){return completed},waitUploads(promise){resolveUpload=promise},setOnline(value){ctx.navigator.onLine=value},setConfirm(value){confirm=value}}
}

test('shared driver/Logistics controls upload MP4 and photos, remove mistakes and require a photo before completion',async()=>{
 for(const session of [false,true]){
  const form=setup({session});form.failLocation();assert.match(form.nodes.geo.textContent,/still submit/)
  form.nodes.videos.files=[new File(['video'],'attempt.mp4',{type:'video/mp4'})];await form.nodes.videos.onchange({target:form.nodes.videos})
  assert.ok(form.calls[0].url.endsWith(session?'/media':'/videos'))
  await form.nodes.complete.onclick();assert.equal(form.calls.length,1);assert.match(form.nodes.msg.textContent,/at least one POD photo/)
  await form.nodes.media.querySelectorAll('button')[0].onclick();assert.ok(form.calls[1].url.includes(session?'/media/':'/photos/'));assert.equal(form.nodes.media.children.length,0)
  form.nodes.camera.files=[new File(['photo'],'photo.png',{type:'image/png'})];await form.nodes.camera.onchange({target:form.nodes.camera});assert.ok(form.calls[2].url.endsWith(session?'/media':'/photos'))
  form.nodes.recipient.value='Receiver';await form.nodes.complete.onclick();assert.equal(form.completed.schedule_status,'COMPLETED');assert.equal(JSON.parse(form.calls[3].options.body).recipient_name,'Receiver');assert.match(form.root.innerHTML,/Delivery confirmed/);assert.deepEqual(form.created,form.revoked);assert.doesNotThrow(()=>form.failLocation());form.cleanup()
 }
})

test('shared failure controls require a reason and submit remarks without a success photo',async()=>{
 const form=setup();form.nodes.fail.onclick();assert.equal(form.calls.length,0);assert.match(form.nodes.msg.textContent,/Choose a reason/)
 form.nodes.reason.value='2';form.nodes.remarks.value='Shop closed';form.nodes.fail.onclick();await new Promise(resolve=>setImmediate(resolve));assert.equal(form.completed.schedule_status,'CANCELLED');assert.deepEqual(JSON.parse(form.calls[0].options.body),{outcome:'CANCELLED',failure_reason_id:2,notes:'Shop closed',latitude:null,longitude:null,gps_accuracy_m:null});form.cleanup()
})

test('delivery roots do not cross-control each other; pending uploads block submission and unmount is safe',async()=>{
 const a=setup(),b=setup();let finish;const pending=new Promise(resolve=>{finish=resolve});a.waitUploads(pending)
 a.nodes.file.files=[new File(['photo'],'a.png',{type:'image/png'})];const work=a.nodes.file.onchange({target:a.nodes.file});assert.equal(a.nodes.complete.disabled,true);assert.equal(b.nodes.complete.disabled,false)
 await a.nodes.complete.onclick();assert.equal(a.calls.length,1);a.cleanup();finish();await work;assert.equal(a.created.length,0);assert.doesNotThrow(()=>a.failLocation());b.cleanup()
})

test('a batch retains individual failures and retry sends only the selected failed file',async()=>{
 let recovered=false;
 const form=setup({uploadResponse:file=>{
  if(file.name==='temporary.png'&&!recovered)return new Response('Bad gateway',{status:502});
  if(file.name==='too-big.png')return Response.json({error:'File exceeds the limit'},{status:413});
  return null;
 }});
 const photo=name=>new File(['photo'],name,{type:'image/png'});
 form.nodes.file.files=['ok.png','temporary.png','too-big.png'].map(photo);
 await form.nodes.file.onchange({target:form.nodes.file});
 const buttons=()=>form.nodes.media.querySelectorAll('button');
 assert.deepEqual(buttons().map(b=>b.textContent),['Remove','Retry upload','Dismiss','Dismiss']);
 await form.nodes.complete.onclick();
 assert.match(form.nodes.msg.textContent,/Retry or dismiss/);
 form.setConfirm(false);
 await buttons()[1].onclick();
 assert.equal(form.calls.length,3);
 assert.match(form.prompts.at(-1),/already attached/);
 form.setConfirm(true);
 recovered=true;
 await buttons()[1].onclick();
 assert.deepEqual(form.calls.map(c=>c.options.body.name),['ok.png','temporary.png','too-big.png','temporary.png']);
 assert.deepEqual(buttons().map(b=>b.textContent),['Remove','Remove','Dismiss']);
 buttons()[2].onclick();
 await form.nodes.complete.onclick();
 assert.equal(form.completed.schedule_status,'COMPLETED');
 form.cleanup();
});

test('an offline upload is held in memory and retried after reconnection',async()=>{
 const form=setup();
 form.setOnline(false);
 form.nodes.camera.files=[new File(['photo'],'offline.png',{type:'image/png'})];
 await form.nodes.camera.onchange({target:form.nodes.camera});
 assert.equal(form.calls.length,0);
 form.setOnline(true);
 await form.nodes.media.querySelectorAll('button')[0].onclick();
 assert.equal(form.calls.length,1);
 assert.equal(form.prompts.length,0);
 assert.deepEqual(form.nodes.media.querySelectorAll('button').map(b=>b.textContent),['Remove']);
 form.cleanup();
});
