import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,stat} from 'node:fs/promises';
import {tmpdir,networkInterfaces} from 'node:os';
import {join} from 'node:path';
import {spawn} from 'node:child_process';
import {PGlite} from '@electric-sql/pglite';
import {colabTokenHours,startApplication} from '../scripts/colabServer.js';
import {hashToken} from '../src/auth.js';

test('Colab token lifetime defaults to seven days and rejects unbounded lifetimes',()=>{
  assert.equal(colabTokenHours(),168);
  for(const hours of [1,'24',168,720])assert.equal(colabTokenHours(hours),Number(hours));
  for(const value of [0,-1,721,1.5,'',null,true,Infinity,'never'])assert.throws(()=>colabTokenHours(value));
});

test('expired workspace tokens can be rotated locally without restarting; expiry and revocation still apply',{timeout:60000},async()=>{
  const state=await mkdtemp(join(tmpdir(),'deliverflow-colab-access-'));
  let app;
  try {
    app=await startApplication({state,port:0,prepareDefault:false});
    const base=`http://127.0.0.1:${app.port}`;
    const status=async token=>(await fetch(base+'/api/reports/management/models',{headers:{Authorization:'Bearer '+token}})).status;
    const before=(await app.db.query('SELECT count(*)::int AS n FROM delivery_requests')).rows[0].n;
    const first=JSON.parse(await readFile(join(state,'access-private.json'),'utf8'));
    assert.equal(first.expires_hours,168);
    assert.ok(Math.abs(Date.parse(first.expires_at)-Date.now()-168*3600000)<60000);
    assert.equal((await stat(join(state,'access-private.json'))).mode&0o777,0o600);
    assert.equal(await status(first.tokens.MANAGEMENT),200);
    assert.equal(await status(first.tokens.SALES),403);
    const marker=JSON.parse(await readFile(join(state,'app-ready.json'),'utf8'));
    assert.equal(marker.listen_host,'0.0.0.0');
    assert.equal(marker.browser_check_version,1);
    const external=Object.values(networkInterfaces()).flat().find(a=>a.family==='IPv4'&&!a.internal);
    if(external){
      const ingress=`http://${external.address}:${app.port}`;
      assert.equal((await fetch(ingress+'/')).status,200);
      assert.equal((await fetch(ingress+'/api/reports/management/models')).status,401);
      assert.equal((await fetch(ingress+'/api/reports/management/models',{headers:{Authorization:'Bearer '+first.tokens.ADMIN}})).status,200);
    }
    assert.equal((await fetch(base+'/colab/browser-check?nonce=invalid')).status,400);
    const handshake=await fetch(base+'/colab/browser-check?nonce='+'a'.repeat(32));
    assert.equal(handshake.status,200);
    assert.equal(handshake.headers.get('cache-control'),'no-store');
    const probe=await handshake.text();assert.ok(probe.includes('deliverflow-browser-ready'));
    assert.ok(!probe.includes(first.tokens.ADMIN));
    await app.db.query('UPDATE api_access_tokens SET expires_at=NOW()-INTERVAL \'1 second\' WHERE token_hash=$1',[hashToken(first.tokens.MANAGEMENT)]);
    assert.equal(await status(first.tokens.MANAGEMENT),401);
    const second=await app.renewAccess();
    assert.notEqual(second.generation,first.generation);
    assert.equal(await status(second.tokens.MANAGEMENT),200);
    assert.equal(await status(first.tokens.ADMIN),401);
    assert.equal((await app.db.query('SELECT count(*)::int AS n FROM delivery_requests')).rows[0].n,before);
    await app.db.query("UPDATE app_users SET is_active=FALSE WHERE email='management@colab.example'");
    const third=await app.renewAccess();
    assert.equal(third.tokens.MANAGEMENT,undefined);
    assert.equal(await status(second.tokens.MANAGEMENT),401);
    await app.stop();app=null;
    app=await startApplication({state,port:0,prepareDefault:false,tokenHours:24});
    const fourth=JSON.parse(await readFile(join(state,'access-private.json'),'utf8'));
    assert.equal(fourth.expires_hours,24);
    assert.ok(Math.abs(Date.parse(fourth.expires_at)-Date.now()-24*3600000)<60000);
    const old=(await app.db.query('SELECT revoked_at FROM api_access_tokens WHERE token_hash=$1',[hashToken(third.tokens.ADMIN)])).rows[0];
    assert.ok(old.revoked_at);
    assert.equal(fourth.tokens.MANAGEMENT,undefined);
  } finally {
    if(app)await app.stop();
    await rm(state,{recursive:true,force:true});
  }
});

test('the CLI handles operator renewal signals and revokes the new tokens on clean shutdown',{timeout:60000},async()=>{
  const state=await mkdtemp(join(tmpdir(),'deliverflow-colab-signal-'));
  const child=spawn(process.execPath,['scripts/colabServer.js'],{cwd:new URL('../',import.meta.url),
    env:{...process.env,DELIVERFLOW_APP_STATE:state,DELIVERFLOW_PORT:'0',DELIVERFLOW_COLAB_TOKEN_HOURS:'24',OLLAMA_API_URL:'http://127.0.0.1:1'},stdio:['ignore','pipe','pipe']});
  let log='',pg;
  child.stdout.on('data',chunk=>{log+=chunk;});child.stderr.on('data',chunk=>{log+=chunk;});
  const done=new Promise(resolve=>child.once('exit',resolve));
  async function until(work){
    for(let i=0;i<500;i++){
      assert.equal(child.exitCode,null,log);
      const result=await work();if(result)return result;
      await new Promise(r=>setTimeout(r,50));
    }
    assert.fail('Timed out waiting for Colab launcher: '+log);
  }
  async function read(name){try{return JSON.parse(await readFile(join(state,name),'utf8'));}catch(error){if(error.code==='ENOENT')return null;throw error;}}
  try {
    const ready=await until(()=>read('app-ready.json'));
    assert.equal(ready.can_renew_access,true);
    const first=await read('access-private.json');
    child.kill('SIGUSR1');
    const next=await until(async()=>{const a=await read('access-private.json');return a?.generation!==first.generation?a:null;});
    assert.equal(next.expires_hours,24);
    const base=`http://127.0.0.1:${ready.port}/api/reports/management/models`;
    assert.equal((await fetch(base,{headers:{Authorization:'Bearer '+first.tokens.ADMIN}})).status,401);
    assert.equal((await fetch(base,{headers:{Authorization:'Bearer '+next.tokens.ADMIN}})).status,200);
    child.kill('SIGTERM');await done;
    assert.equal(child.exitCode,0,log);
    pg=new PGlite(join(state,'database'));await pg.waitReady;
    const row=(await pg.query('SELECT revoked_at FROM api_access_tokens WHERE token_hash=$1',[hashToken(next.tokens.ADMIN)])).rows[0];
    assert.ok(row.revoked_at);
  } finally {
    if(child.exitCode===null){child.kill('SIGKILL');await done;}
    if(pg)await pg.close();
    await rm(state,{recursive:true,force:true});
  }
});
