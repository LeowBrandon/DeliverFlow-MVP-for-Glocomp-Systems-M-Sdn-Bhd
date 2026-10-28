import test from 'node:test';
import assert from 'node:assert/strict';
import {modelFixture} from './helpers/modelFixture.js';

test('integrated model jobs preserve permissions, one snapshot, per-model audits and feedback',{timeout:60000},async t=>{
  const f=await modelFixture(),period={from:'2026-10-01',to:'2026-10-31'};
  const prefix='/api/reports/management';
  async function call(role,path,body,status=200){
    if(body && ['/insights','/insights/compare','/insights/jobs'].includes(path))body={...body,evaluation:true};
    const r=await fetch(f.base+prefix+path,{method:body===undefined?'GET':'POST',
      headers:{'Content-Type':'application/json',...(role?{Authorization:'Bearer '+f.tokens[role]}:{})},
      ...(body===undefined?{}:{body:JSON.stringify(body)})});
    const data=await r.json();assert.equal(r.status,status,JSON.stringify(data));return data;
  }
  async function finish(id){
    for(let i=0;i<300;i++){
      const job=await call('MANAGEMENT','/insights/jobs/'+id);
      if(job.status!=='running'){assert.equal(job.status,'complete');return job.result;}
      await new Promise(r=>setTimeout(r,10));
    }
    assert.fail('Model job did not finish');
  }
  try{
    await t.test('anonymous and non-management roles cannot create or read jobs',async()=>{
      for(const role of [null,'SALES','LOGISTICS','DRIVER']){
        await call(role,'/insights/jobs',{...period,mode:'compare'},role?403:401);
        await call(role,'/insights/jobs/missing',undefined,role?403:401);
      }
      assert.equal(f.calls.length,0);
    });
    await t.test('invalid modes, periods and arbitrary model IDs fail before report or provider calls',async()=>{
      const before=f.counts().reportQueries;
      for(const body of [{...period,mode:'other'},{...period,mode:'single',model_id:'https://injected.example'},
        {...period,mode:'compare',model_id:'qwen3-4b'},{...period,mode:'compare',metrics:[]},
        {from:'bad',to:period.to,mode:'compare'}])await call('MANAGEMENT','/insights/jobs',body,400);
      assert.equal(f.counts().reportQueries,before);
    });
    let result;
    await t.test('comparison responds 202, runs sequentially, isolates failures and returns only to its actor',async()=>{
      f.faults.set('qwen3:4b','invalid');
      const before=f.counts().reportQueries;
      const job=await call('MANAGEMENT','/insights/jobs',{...period,mode:'compare'},202);
      await call('ADMIN','/insights/jobs/'+job.id,undefined,404);
      await call('MANAGEMENT','/insights/jobs',{...period,mode:'compare'},409);
      result=await finish(job.id);
      assert.equal(f.counts().reportQueries,before+1);assert.equal(f.counts().peak,1);
      assert.deepEqual(result.comparison.results.map(r=>r.source),['ai','rules','ai']);
      assert.equal(new Set(result.comparison.results.map(r=>r.run_id)).size,3);
      assert.ok(f.calls.every(c=>JSON.stringify(c.payload.messages)===JSON.stringify(f.calls[0].payload.messages)));
      for(const value of result.comparison.results){
        const record=(await f.db.query('SELECT * FROM ai_insight_runs WHERE id=$1',[value.run_id])).rows[0];
        assert.equal(record.model,value.model);assert.equal(record.snapshot_id,result.report.snapshot_id);
      }
    });
    await t.test('feedback and single-model jobs retain model and user identity',async()=>{
      const id=result.comparison.results[0].run_id;
      await call('ADMIN','/insights/'+id+'/feedback',{rating:'useful'},404);
      await call('MANAGEMENT','/insights/'+id+'/feedback',{rating:'useful'});
      const job=await call('MANAGEMENT','/insights/jobs',{...period,mode:'single',model_id:'qwen3-8b'},202);
      const output=await finish(job.id);
      assert.equal(output.insight.model_id,'qwen3-8b');assert.equal(output.insight.cached,true);
    });
    await t.test('revoked credentials cannot retrieve previously completed results',async()=>{
      const job=await call('MANAGEMENT','/insights/jobs',{from:'2020-01-01',to:'2020-01-01',mode:'compare'},202);
      const output=await finish(job.id);assert.ok(output.comparison.results.every(r=>r.reason==='empty'&&!r.attempted));
      await f.db.query('UPDATE api_access_tokens SET revoked_at=NOW() WHERE user_id=$1',[f.users.MANAGEMENT]);
      await call('MANAGEMENT','/insights/jobs/'+job.id,undefined,401);
    });
  }finally{await f.close();}
});
