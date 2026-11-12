import express from 'express';
import {PGlite} from '@electric-sql/pglite';
import {mkdir,readFile,readdir,writeFile,rename} from 'node:fs/promises';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {join,resolve} from 'node:path';
import {randomBytes} from 'node:crypto';
import {createApp} from '../server.js';
import {hashToken} from '../src/auth.js';
import {managementReport} from '../src/services/managementReport.js';
import {migrationChecksums} from '../src/services/migrationChecksum.js';
import {createConfiguredInsightService} from '../src/services/insightProvider.js';
import {transaction} from '../src/services/deliveries.js';

export function colabTokenHours(value=168) {
  const hours=Number(value);
  if(!['string','number'].includes(typeof value)||!Number.isInteger(hours)||hours<1||hours>720)throw new Error('Colab token lifetime must be a whole number from 1 to 720 hours');
  return hours;
}

export function serialPool(pg) {
  let tail=Promise.resolve();
  async function lock(){let unlock;const next=new Promise(r=>{unlock=r});const previous=tail;tail=next;await previous;return unlock;}
  async function query(sql,args){const out=await pg.query(sql,args);return {...out,rowCount:out.affectedRows??out.rows.length};}
  return {
    async query(sql,args){const unlock=await lock();try{return await query(sql,args);}finally{unlock();}},
    async connect(){const unlock=await lock();let released=false;return {query,release(){if(!released){released=true;unlock();}}};},
  };
}

async function initialise(pg,project) {
  await pg.exec('CREATE TABLE IF NOT EXISTS schema_migrations(filename TEXT PRIMARY KEY,checksum CHAR(64) NOT NULL,applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW())');
  const folder=join(project,'database/migrations');
  for(const filename of (await readdir(folder)).filter(n=>/^\d{3}_.+\.sql$/.test(n)).sort()) {
    const sql=await readFile(join(folder,filename),'utf8'),checksums=migrationChecksums(sql);
    const previous=(await pg.query('SELECT checksum FROM schema_migrations WHERE filename=$1',[filename])).rows[0];
    if(previous){if(!checksums.compatible.has(previous.checksum))throw new Error('Applied migration changed: '+filename);continue;}
    await pg.transaction(async tx=>{await tx.exec(sql);await tx.query('INSERT INTO schema_migrations(filename,checksum) VALUES($1,$2)',[filename,checksums.canonical]);});
  }
  await pg.exec('CREATE TABLE IF NOT EXISTS colab_workspace_meta(key TEXT PRIMARY KEY,value TEXT NOT NULL)');
  const seeded=(await pg.query("SELECT value FROM colab_workspace_meta WHERE key='initialised'")).rows[0];
  if(!seeded)await pg.transaction(async tx=>{
    await tx.exec(await readFile(join(project,'database/seeds/001_demo_approval_workflows.sql'),'utf8'));
    const users={};
    for(const role of ['ADMIN','MANAGEMENT','LOGISTICS','SALES','PROCUREMENT','PRODUCT','DRIVER']) {
      users[role]=(await tx.query('INSERT INTO app_users(full_name,email,role) VALUES($1,$2,$3) RETURNING id',
        [`Colab ${role[0]+role.slice(1).toLowerCase()}`,`${role.toLowerCase()}@colab.example`,role])).rows[0].id;
    }
    await tx.query("INSERT INTO delivery_pricing(delivery_type,base_cost_rm,per_kg_rm,updated_by) VALUES('NORMAL',300,0,$1),('PROJECT',600,0,$1)",[users.MANAGEMENT]);
    const vehicle=(await tx.query("INSERT INTO vehicles(plate_number,vehicle_type,max_load_kg) VALUES('SAMPLE-VAN-001','VAN',1000) RETURNING id")).rows[0].id;
    const workflow=(await tx.query("SELECT id,name,conditions FROM approval_workflows WHERE name='Demo Normal Low Cost'")).rows[0];
    const today=new Date(Date.now()+8*3600000).toISOString().slice(0,10);
    for(let i=0;i<12;i++) {
      const state=i<4?'PENDING':i<10?'APPROVED':i===10?'DRAFT':'REJECTED';
      const when=new Date(Date.parse(today+'T00:00:00Z')-Math.min(i%3,Number(today.slice(-2))-1)*86400000).toISOString().slice(0,10);
      const request=(await tx.query(`INSERT INTO delivery_requests(requested_by,customer_name,delivery_address,customer_contact_name,customer_contact_phone,
        delivery_type,requested_date,preferred_run,status,shipment_weight_kg,estimated_cost_rm,requirements,destination_region)
        VALUES($1,$2,'Sample address, Kuala Lumpur','Sample Contact','0000000000','NORMAL',$3,'MORNING',$4,10,$5,'Sample record for this Colab workspace','Kuala Lumpur') RETURNING id`,
        [users.SALES,`Sample Customer ${i+1}`,when,state,i===2||i===9?null:'300.00'])).rows[0];
      await tx.query('UPDATE delivery_requests SET packages=$2::jsonb WHERE id=$1',[request.id,JSON.stringify([{unit:'BX',quantity:1,gross_weight_kg:10}])]);
      if(state!=='DRAFT') {
        const snapshot=(await tx.query('SELECT * FROM delivery_requests WHERE id=$1',[request.id])).rows[0];
        const instance=(await tx.query(`INSERT INTO delivery_approval_instances(delivery_request_id,source_workflow_id,workflow_name_snapshot,conditions_snapshot,request_snapshot,status)
          VALUES($1,$2,$3,$4,$5,$6) RETURNING id`,[request.id,workflow.id,workflow.name,JSON.stringify(workflow.conditions),JSON.stringify(snapshot),state])).rows[0];
        const step=(await tx.query(`INSERT INTO delivery_approval_instance_steps(approval_instance_id,step_order,approver_role,is_required,status)
          VALUES($1,1,'LOGISTICS',TRUE,$2) RETURNING id`,[instance.id,state==='PENDING'?'READY':state])).rows[0];
        if(state==='APPROVED'||state==='REJECTED')await tx.query(`INSERT INTO delivery_approval_records(delivery_request_id,approval_instance_step_id,decided_by,decision,remarks)
          VALUES($1,$2,$3,$4,'Sample workspace record')`,[request.id,step.id,users.LOGISTICS,state]);
      }
      if(i===7)await tx.query("UPDATE delivery_requests SET preferred_run='AFTERNOON' WHERE id=$1",[request.id]);
      if(i>=4&&i<=7)await tx.query(`INSERT INTO delivery_schedules(delivery_request_id,vehicle_id,scheduled_start,scheduled_end,status,scheduled_by)
        VALUES($1,$2,$3,$4,$5,$6)`,[request.id,vehicle,`${when}T${i===7?'15':'10'}:00:00+08:00`,`${when}T${i===7?'17':'12'}:00:00+08:00`,i<7?'COMPLETED':'PLANNED',users.LOGISTICS]);
    }
    await tx.query("INSERT INTO colab_workspace_meta(key,value) VALUES('initialised','sample-workspace-v1')");
  });
}

export async function startApplication({state,project=fileURLToPath(new URL('../../',import.meta.url)),port=8000,
  modelBase='http://127.0.0.1:11434',fetchImpl=fetch,prepareDefault=true,tokenHours=168,listenHost='0.0.0.0'}={}) {
  if(!state)throw new Error('A private workspace state directory is required');
  if(!['127.0.0.1','0.0.0.0'].includes(listenHost))throw new Error('Colab bind host must be 127.0.0.1 or 0.0.0.0');
  tokenHours=colabTokenHours(tokenHours);
  state=resolve(state);await mkdir(state,{recursive:true,mode:0o700});
  const pg=new PGlite(join(state,'database'));await pg.waitReady;
  let server,stopped=false;
  try {
    await initialise(pg,project);
    const db=serialPool(pg),tokens={},ids=new Set();
    let accessQueue=Promise.resolve();
    function renewAccess() {
      const pending=accessQueue.then(async()=>{
        if(stopped)throw new Error('DeliverFlow is stopping');
        const next={},generation=randomBytes(16).toString('hex');
        let expiresAt;
        await transaction(db,async tx=>{
          for(const role of ['ADMIN','MANAGEMENT','LOGISTICS','SALES','PROCUREMENT','PRODUCT','DRIVER']) {
            const user=(await tx.query('SELECT id,is_active,role FROM app_users WHERE email=$1 FOR SHARE',[`${role.toLowerCase()}@colab.example`])).rows[0];
            if(!user)continue;
            ids.add(user.id);
            await tx.query('UPDATE api_access_tokens SET revoked_at=NOW() WHERE user_id=$1 AND revoked_at IS NULL',[user.id]);
            if(!user.is_active||user.role!==role)continue;
            const token=randomBytes(32).toString('hex');
            const issued=(await tx.query("INSERT INTO api_access_tokens(user_id,token_hash,expires_at) VALUES($1,$2,NOW()+$3*INTERVAL '1 hour') RETURNING expires_at",[user.id,hashToken(token),tokenHours])).rows[0];
            expiresAt=issued.expires_at;next[role]=token;
          }
        });
        const access={tokens:next,expires_hours:tokenHours,expires_at:expiresAt??null,generation};
        const temporary=join(state,'access-private.json.tmp');
        await writeFile(temporary,JSON.stringify(access,null,2),{mode:0o600});
        await rename(temporary,join(state,'access-private.json'));
        for(const role of Object.keys(tokens))delete tokens[role];
        Object.assign(tokens,next);
        return access;
      });
      accessQueue=pending.catch(()=>{});
      return pending;
    }
    await renewAccess();
    const service=createConfiguredInsightService({env:{...process.env,AI_ENABLED:'true',AI_RUNTIME:'ollama',AI_BASE_URL:modelBase+'/v1',AI_DEFAULT_MODEL:'qwen3-8b',AI_REASONING_EFFORT:'none',AI_RESPONSE_FORMAT:'json_schema',AI_TIMEOUT_MS:'30000',AI_MAX_CONCURRENCY:'1'},fetchImpl});
    const app=express();app.disable('x-powered-by');
    app.get('/colab/ready',(req,res)=>res.json({ready:true,workspace:'Colab',default_model:'qwen3-8b'}));
    // Public readiness handshake only; never return user, report or token data.
    app.get('/colab/browser-check',(req,res)=>{
      const nonce=req.query.nonce;
      if(typeof nonce!=='string'||!/^[a-f0-9]{32}$/.test(nonce))return res.status(400).type('text').send('Invalid browser check');
      res.set('Cache-Control','no-store').type('html').send('<!doctype html><html><body><script>parent.postMessage('
        +JSON.stringify({type:'deliverflow-browser-ready',nonce})+',"*");</script></body></html>');
    });
    app.use(express.static(join(project,'frontend/dist'),{dotfiles:'deny'}));
    app.use(createApp(db,service));
    app.use((error,req,res,next)=>{
      if(res.headersSent)return next(error);
      const status=Number.isInteger(error.status)?error.status:500;
      res.status(status).json({error:status<500?error.message:'DeliverFlow could not complete the request.'});
    });
    // Colab's ingress must reach the app through its runtime network interface.
    // Ollama remains on loopback; only the authenticated web app uses this bind.
    server=app.listen(port,listenHost);await new Promise((r,j)=>{server.once('listening',r);server.once('error',j)});
    const today=new Date(Date.now()+8*3600000).toISOString().slice(0,10);
    if(prepareDefault&&service.prepareDefault){
      const report=await managementReport(db,{from:today.slice(0,8)+'01',to:today});
      void service.prepareDefault(report).catch(error=>console.error('Background default model preparation:',error.message));
    }
    await writeFile(join(state,'app-ready.json'),JSON.stringify({port:server.address().port,status:service.status(),started_at:new Date().toISOString(),can_renew_access:true,listen_host:listenHost,browser_check_version:1,features_version:'w8-forms-v1',source_commit:process.env.DELIVERFLOW_SOURCE_COMMIT??null}));
    async function stop(){
      if(stopped)return;stopped=true;
      if(server){server.closeAllConnections();await new Promise(r=>server.close(r));}
      await accessQueue;
      await db.query('UPDATE api_access_tokens SET revoked_at=NOW() WHERE user_id=ANY($1::bigint[]) AND revoked_at IS NULL',[[...ids]]);
      await pg.close();
    }
    return {app,db,pg,service,tokens,port:server.address().port,renewAccess,stop};
  }catch(error){if(server)server.closeAllConnections();if(server)await new Promise(r=>server.close(r));await pg.close();throw error;}
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href) {
  const instance=await startApplication({state:process.env.DELIVERFLOW_APP_STATE,port:Number(process.env.DELIVERFLOW_PORT??8000),
    modelBase:process.env.OLLAMA_API_URL??'http://127.0.0.1:11434',tokenHours:process.env.DELIVERFLOW_COLAB_TOKEN_HOURS??168,
    listenHost:process.env.DELIVERFLOW_COLAB_LISTEN_HOST??'0.0.0.0'});
  console.log('DeliverFlow is ready. Open it using the Colab app link.');
  // Trusted notebook operator only: no HTTP route can renew expired credentials.
  process.on('SIGUSR1',()=>void instance.renewAccess().catch(error=>console.error('Access renewal failed:',error.message)));
  for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>void instance.stop().then(()=>process.exit(0)));
}
