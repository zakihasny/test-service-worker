import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp, authorized } from '../src/http.js';
import { AppError } from '../src/validation.js';
const options={apiToken:'operator-test-only-'.repeat(3),cronSecret:'cron-test-only-'.repeat(3)};
async function fixture(t,overrides={}) {
  const calls=[];
  const repository={overview:async()=>({counts:{},alerts:[],reports:[]}),jobs:async()=>[],inventory:async()=>[],
    submit:async(kind,payload,key)=>{calls.push({kind,payload,key});return {id:'job-id',status:'queued'};},...overrides.repository};
  const server=createApp({repository,options,health:overrides.health});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
  const base=`http://127.0.0.1:${server.address().port}`;
  return {calls,base,get:(path,init={})=>fetch(`${base}${path}`,{...init,headers:{Authorization:`Bearer ${options.apiToken}`,...init.headers}})};
}
test('public static assets and liveness have security headers; source is private',async t=>{
  const f=await fixture(t);
  const page=await f.get('/');assert.equal(page.status,200);assert.match(await page.text(),/Employee/);
  assert.match(page.headers.get('content-security-policy'),/frame-ancestors 'none'/);
  for(const path of ['/app.js','/styles.css','/healthz']) assert.equal((await f.get(path,{headers:{Authorization:''}})).status,200);
  for(const path of ['/.env','/src/config.js','/package.json','/__proto__']) assert.equal((await f.get(path)).status,404);
  assert.equal(await (await f.get('/healthz',{method:'HEAD'})).text(),'');
});
test('readiness returns 503 for dependency outage without making liveness fail',async t=>{
  const f=await fixture(t,{health:async()=>({database:true,queue:false})});
  assert.equal((await f.get('/health/ready')).status,503);assert.equal((await f.get('/healthz')).status,200);
});
test('authenticated API fails closed and separates Cron token',async t=>{
  const f=await fixture(t);
  assert.equal(authorized(undefined,options.apiToken),false);assert.equal(authorized('Bearer ',''),false);
  assert.equal((await f.get('/api/jobs',{headers:{Authorization:''}})).status,401);
  assert.equal((await f.get('/api/jobs',{headers:{Authorization:`Bearer ${options.cronSecret}`}})).status,401);
  assert.equal((await f.get('/api/jobs')).status,200);
  assert.equal((await f.get('/api/cron/license.scan',{method:'POST'})).status,401);
});
test('job creation validates payload, media type, method and idempotency key',async t=>{
  const f=await fixture(t);
  const body=JSON.stringify({kind:'site.create',payload:{name:' Jakarta ',city:'DKI'}});
  const headers={'Content-Type':'application/json','Idempotency-Key':'test-site-1'};
  assert.equal((await f.get('/api/jobs',{method:'POST',headers,body})).status,202);
  assert.deepEqual(f.calls,[{kind:'site.create',payload:{name:'Jakarta',city:'DKI'},key:'test-site-1'}]);
  assert.equal((await f.get('/api/jobs',{method:'POST',headers:{'Content-Type':'application/json'},body})).status,400);
  assert.equal((await f.get('/api/jobs',{method:'POST',headers,body:'{'})).status,400);
  assert.equal((await f.get('/api/jobs',{method:'POST',body})).status,415);
  assert.equal((await f.get('/api/jobs',{method:'DELETE'})).status,405);
  assert.equal((await f.get('/api/jobs',{method:'POST',headers,body:'x'.repeat(33000)})).status,413);
});
test('cross-origin browser mutations are rejected',async t=>{
  const f=await fixture(t);
  const response=await f.get('/api/jobs',{method:'POST',headers:{Origin:'https://evil.invalid','Content-Type':'application/json','Idempotency-Key':'test-origin'},body:'{}'});
  assert.equal(response.status,403);assert.equal(f.calls.length,0);
});
test('Cron derives stable job keys server-side and ignores injected threshold',async t=>{
  const f=await fixture(t);const init={method:'POST',headers:{Authorization:`Bearer ${options.cronSecret}`,'Content-Type':'application/json'},body:JSON.stringify({asOf:'2026-09-16',thresholdDays:999})};
  assert.equal((await f.get('/api/cron/license.scan',init)).status,202);
  assert.equal((await f.get('/api/cron/license.scan',init)).status,202);
  assert.equal(f.calls[0].key,f.calls[1].key);assert.equal(f.calls[0].payload.thresholdDays,30);
});
test('NEO Cron accepts authenticated empty POST without a body or content-type field',async t=>{
  const f=await fixture(t);const headers={Authorization:`Bearer ${options.cronSecret}`};
  const before=new Date().toISOString().slice(0,10);
  for (const kind of ['license.scan','report.generate']) {
    for (const extra of [{},{'Content-Type':'application/json'}]) assert.equal((await f.get(`/api/cron/${kind}`,{method:'POST',headers:{...headers,...extra}})).status,202);
  }
  const after=new Date().toISOString().slice(0,10);
  for (const call of f.calls) {assert.ok([before,after].includes(call.payload.asOf));assert.equal(call.key,`cron:${call.kind}:${call.payload.asOf}`);}
  assert.equal(f.calls[0].payload.thresholdDays,30);assert.equal(f.calls.length,4);
});
test('empty Cron requests still enforce token, POST, same origin and supported job kinds',async t=>{
  const f=await fixture(t);const headers={Authorization:`Bearer ${options.cronSecret}`};
  assert.equal((await f.get('/api/cron/license.scan',{method:'POST'})).status,401);
  assert.equal((await f.get('/api/cron/license.scan',{method:'POST',headers:{Authorization:''}})).status,401);
  assert.equal((await f.get('/api/cron/license.scan',{headers})).status,405);
  assert.equal((await f.get('/api/cron/license.scan',{method:'POST',headers:{...headers,Origin:'https://evil.invalid'}})).status,403);
  assert.equal((await f.get('/api/cron/site.create',{method:'POST',headers})).status,400);
  assert.equal(f.calls.length,0);
});
test('Cron nonempty requests require bounded valid JSON objects; ordinary jobs still require JSON',async t=>{
  const f=await fixture(t);const headers={Authorization:`Bearer ${options.cronSecret}`,'Content-Type':'application/json'};
  for (const body of ['{','null','[]','1','"text"',' ']) assert.equal((await f.get('/api/cron/license.scan',{method:'POST',headers,body})).status,400);
  assert.equal((await f.get('/api/cron/license.scan',{method:'POST',headers:{...headers,'Content-Type':'text/plain'},body:'{}'})).status,415);
  assert.equal((await f.get('/api/cron/license.scan',{method:'POST',headers,body:'x'.repeat(33000)})).status,413);
  assert.equal((await f.get('/api/jobs',{method:'POST'})).status,415);
  assert.equal((await f.get('/api/jobs',{method:'POST',headers:{'Content-Type':'application/json'}})).status,400);
  assert.equal(f.calls.length,0);
});
test('expected conflicts retain status; internal errors do not leak secrets',async t=>{
  const f=await fixture(t,{repository:{jobs:async()=>{throw new Error('private-password');},overview:async()=>{throw new AppError(409,'Conflict');}}});
  const response=await f.get('/api/jobs');assert.equal(response.status,503);assert.doesNotMatch(await response.text(),/private-password/);
  assert.equal((await f.get('/api/overview')).status,409);
});
test('failed authentication has a bounded per-process throttle',async t=>{
  const f=await fixture(t);
  for(let i=0;i<30;i++) assert.equal((await f.get('/api/jobs',{headers:{Authorization:'bad'}})).status,401);
  assert.equal((await f.get('/api/jobs',{headers:{Authorization:'bad'}})).status,429);
});
