import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readdir,readFile } from 'node:fs/promises';
import pg from 'pg';
import pool from '../src/config/db.js';
import { createDemoApp,demoRoles } from '../src/services/demoAccess.js';

test('isolated remote demo requires authorized email/key, CSRF, expiry and role-specific API authorization',async()=>{
  const schema=`df_demo_${Date.now()}_${randomBytes(4).toString('hex')}`;
  let db,server;
  try {
    assert.throws(()=>createDemoApp({db:pool,recipients:[],expiresAt:new Date(),distPath:'/unused'}),/isolated/);
    await pool.query(`CREATE SCHEMA ${schema}`);
    db=new pg.Pool({...pool.options,password:pool.options.password,options:`-c search_path=${schema}`});
    const migrations=new URL('../../database/migrations/',import.meta.url);
    for(const file of (await readdir(migrations)).filter(f=>/^\d{3}_.+\.sql$/.test(f)).sort()) await db.query(await readFile(new URL(file,migrations),'utf8'));
    const users={};for(const role of demoRoles) users[role]=(await db.query('INSERT INTO app_users(full_name,email,role) VALUES($1,$2,$3) RETURNING id',[role,`${role}@demo.test.invalid`,role])).rows[0].id;
    await db.query(await readFile(new URL('../../database/seeds/001_demo_approval_workflows.sql',import.meta.url),'utf8'));
    await db.query("INSERT INTO delivery_pricing(delivery_type,base_cost_rm,per_kg_rm,updated_by) VALUES('NORMAL',300,0,$1),('PROJECT',300,0,$1)",[users.MANAGEMENT]);
    const key=randomBytes(24).toString('hex');let clock=Date.now();
    server=createDemoApp({db,recipients:[{email:'allowed@example.test',key,users}],expiresAt:new Date(clock+3600000),distPath:new URL('../../frontend/dist/',import.meta.url).pathname.replace(/^\/([A-Za-z]:)/,'$1'),now:()=>clock}).listen(0,'127.0.0.1');
    await new Promise(resolve=>server.once('listening',resolve));const root=`http://127.0.0.1:${server.address().port}`;
    const request=(path,body,headers={})=>fetch(root+path,{method:body===undefined?'GET':'POST',headers:{...(body===undefined?{}:{'Content-Type':'application/json',Origin:root}),...headers},body:body===undefined?undefined:JSON.stringify(body),redirect:'manual'});
    assert.equal((await request('/api/requests')).status,401);
    assert.equal((await request('/api/db-health')).status,401);
    assert.equal((await request('/demo/context')).status,401);
    assert.equal((await request('/demo/login',{email:'other@example.test',key})).status,401);
    assert.equal((await request('/demo/login',{email:'allowed@example.test',key:'wrong'})).status,401);
    assert.equal((await request('/demo/login',{email:'allowed@example.test',key},{Origin:'https://other.example'})).status,403);
    const login=await request('/demo/login',{email:'allowed@example.test',key},{'x-forwarded-proto':'https'});assert.equal(login.status,200);
    const cookie=login.headers.get('set-cookie').split(';')[0];assert.match(login.headers.get('set-cookie'),/HttpOnly/);assert.match(login.headers.get('set-cookie'),/Secure/);assert.match(login.headers.get('set-cookie'),/SameSite=Strict/);
    const html=await (await request('/demo',undefined,{Cookie:cookie})).text();
    const csrf=/const csrf="([a-f0-9]+)"/.exec(html)[1];assert.equal(html.includes(key),false);
    assert.equal((await request('/demo/role',{role:'ADMIN'},{Cookie:cookie})).status,403);
    let previous;
    for(const role of demoRoles) {
      const selected=await request('/demo/role',{role},{Cookie:cookie,'X-Demo-CSRF':csrf});assert.equal(selected.status,200);
      if(role==='DRIVER') assert.match((await selected.json()).redirect,/^\/pod\/[a-f0-9]{64}$/);
      const context=await (await request('/demo/context',undefined,{Cookie:cookie})).json();assert.equal(context.user.role,role);
      const me=await (await request('/api/me',undefined,{Authorization:`Bearer ${context.token}`})).json();assert.equal(me.role,role);
      const config=await request('/api/config/pricing',undefined,{Authorization:`Bearer ${context.token}`});assert.equal(config.status,['MANAGEMENT','ADMIN'].includes(role)?200:403);
      if(previous) assert.equal((await request('/api/me',undefined,{Authorization:`Bearer ${previous}`})).status,401);
      previous=context.token;
    }
    assert.equal((await request('/demo/role',{role:'ROOT'},{Cookie:cookie,'X-Demo-CSRF':csrf})).status,400);
    assert.equal((await request('/demo/logout',{}, {Cookie:cookie,'X-Demo-CSRF':csrf})).status,200);
    assert.equal((await request('/api/me',undefined,{Authorization:`Bearer ${previous}`})).status,401);
    assert.equal((await request('/demo/context',undefined,{Cookie:cookie})).status,401);
    clock+=3600001;assert.equal((await request('/demo')).status,410);
    console.log(`Demo test schema retained: ${schema}`);
  } finally {if(server)await new Promise(resolve=>server.close(resolve));if(db)await db.end();await pool.end();}
});
