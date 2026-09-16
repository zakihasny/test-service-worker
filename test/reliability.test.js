import test from 'node:test';
import assert from 'node:assert/strict';
import { transaction } from '../src/db.js';
import { relayOne } from '../src/outbox.js';
import { Repository, classify, handleBusiness } from '../src/repository.js';
import { fingerprint } from '../src/validation.js';
import { migrate } from '../src/migrate.js';
const id='ab8198b2-5339-4cae-850d-81e3e9d00a2b';
function fakePool(handler=async()=>({rows:[]})) {
  const calls=[];let releases=0;
  const client={query:async(sql,params)=>{calls.push({sql,params});return handler(sql,params);},release:()=>{releases++;}};
  return {calls,client,get releases(){return releases;},connect:async()=>client};
}
test('transaction commits on one client and releases it',async()=>{
  const pool=fakePool();assert.equal(await transaction(pool,async client=>{assert.equal(client,pool.client);await client.query('BUSINESS');return 7;}),7);
  assert.deepEqual(pool.calls.map(c=>c.sql),['BEGIN',"SET LOCAL statement_timeout = '20s'","SET LOCAL lock_timeout = '5s'",'BUSINESS','COMMIT']);assert.equal(pool.releases,1);
});
test('transaction rolls back business failure and commit uncertainty',async()=>{
  for(const atCommit of [false,true]) {
    const error=Error('test');const pool=fakePool(async sql=>{if(sql==='COMMIT'&&atCommit)throw error;return {rows:[]};});
    await assert.rejects(transaction(pool,async()=>{if(!atCommit)throw error;}),error);
    assert.equal(pool.calls.at(-1).sql,'ROLLBACK');assert.equal(pool.releases,1);
  }
});
test('outbox marks delivered only after JetStream PubAck',async()=>{
  const row={id:'1',job_id:id,generation:0,channel:'commands',payload:{jobId:id,generation:0},attempts:0};
  const pool=fakePool(async sql=>({rows:sql.startsWith('SELECT')?[row]:[]}));
  const broker={publish:async r=>{assert.equal(r,row);assert.equal(pool.calls.some(c=>c.sql.includes('published_at=now()')),false);return {seq:42};}};
  assert.equal(await relayOne(pool,broker),true);
  assert.deepEqual(pool.calls.find(c=>c.sql.includes('published_at=now()')).params,['1',42]);assert.equal(pool.calls.at(-1).sql,'COMMIT');
  assert.match(pool.calls.find(c=>c.sql.startsWith('SELECT')).sql,/SKIP LOCKED/);
});
test('outbox retries publish outage without marking delivery',async()=>{
  const pool=fakePool(async sql=>({rows:sql.startsWith('SELECT')?[{id:'1',attempts:99}]:[]}));
  assert.equal(await relayOne(pool,{publish:async()=>{throw Error();}}),false);
  assert.equal(pool.calls.some(c=>c.sql.includes('published_at=now()')),false);
  assert.deepEqual(pool.calls.find(c=>c.sql.startsWith('UPDATE')).params,['1',60]);assert.equal(pool.calls.at(-1).sql,'COMMIT');
});
test('new job and command outbox are created before commit',async()=>{
  const job={id,kind:'site.create',generation:0,status:'queued',attempts:0};
  const pool=fakePool(async sql=>({rows:sql.startsWith('INSERT INTO operations.jobs')?[job]:[]}));
  const result=await new Repository(pool).submit('site.create',{name:'QA',city:'Jakarta'},'request-123');
  assert.equal(result.id,id);assert.equal(result.duplicate,false);
  assert.equal(pool.calls.filter(c=>c.sql.startsWith('INSERT INTO operations.outbox')).length,1);
  assert.equal(pool.calls.at(-1).sql,'COMMIT');assert.equal(result.payload,undefined);
});
test('duplicate request reuses job, conflicting payload rolls back',async()=>{
  const job={id,status:'queued',fingerprint:fingerprint('site.create',{name:'QA',city:'Jakarta'})};
  const pool=fakePool(async sql=>({rows:sql.startsWith('SELECT * FROM operations.jobs')?[job]:[]}));
  const repo=new Repository(pool);
  assert.equal((await repo.submit('site.create',{name:'QA',city:'Jakarta'},'request-123')).duplicate,true);
  assert.equal(pool.calls.some(c=>c.sql.startsWith('INSERT INTO operations.outbox')),false);
  await assert.rejects(repo.submit('site.create',{name:'Different',city:'Jakarta'},'request-123'),{code:'IDEMPOTENCY_CONFLICT'});
  assert.equal(pool.calls.at(-1).sql,'ROLLBACK');
});
test('redelivered completed job and stale generation have no business effect',async()=>{
  for(const job of [{id,generation:0,status:'completed'},{id,generation:1,status:'queued'}]) {
    const pool=fakePool(async sql=>({rows:sql.startsWith('SELECT *')?[job]:[]}));
    assert.equal((await new Repository(pool).process({jobId:id,generation:0})).status,'ignored');
    assert.equal(pool.calls.some(c=>/INSERT|UPDATE/.test(c.sql)&&!c.sql.includes('FOR UPDATE')),false);
  }
});
test('business retry limit creates dead-letter outbox atomically',async()=>{
  const job={id,kind:'site.create',payload:{name:'QA',city:'Jakarta'},generation:0,status:'queued',attempts:4};
  const pool=fakePool(async(sql,params)=>{
    if(sql.startsWith('INSERT INTO operations.sites'))throw Object.assign(Error(),{code:'40001'});
    if(sql.startsWith('SELECT *'))return {rows:[job]};
    if(sql.startsWith('UPDATE operations.jobs'))return {rows:[{...job,status:params[2],error_code:params[3]}]};
    return {rows:[]};
  });
  assert.equal((await new Repository(pool,{maxAttempts:5}).process({jobId:id,generation:0})).status,'failed');
  const enqueue=pool.calls.find(c=>c.sql.startsWith('INSERT INTO operations.outbox'));
  assert.equal(enqueue.params[1],'dead');assert.equal(pool.calls.filter(c=>c.sql==='ROLLBACK').length,1);
  assert.equal(pool.calls.at(-1).sql,'COMMIT');
});
test('transient error below limit preserves queued job without dead letter',async()=>{
  const job={id,kind:'site.create',payload:{name:'QA',city:'Jakarta'},generation:0,status:'queued',attempts:0};
  const pool=fakePool(async(sql,params)=>{
    if(sql.startsWith('INSERT INTO operations.sites'))throw Object.assign(Error(),{code:'40001'});
    return {rows:sql.startsWith('SELECT *')?[job]:sql.startsWith('UPDATE operations.jobs')?[{...job,status:params[2]}]:[]};
  });
  assert.deepEqual(await new Repository(pool).process({jobId:id,generation:0}),{status:'retry',delayMs:2000});
  assert.equal(pool.calls.some(c=>c.sql.startsWith('INSERT INTO operations.outbox')),false);
});
test('manual retry increments generation, clears state and re-enqueues',async()=>{
  const job={id,kind:'site.create',status:'failed',generation:0};
  const pool=fakePool(async sql=>({rows:sql.startsWith('SELECT *')?[job]:sql.startsWith('UPDATE operations.jobs')?[{...job,status:'queued',generation:1,attempts:0}]:[]}));
  assert.equal((await new Repository(pool).retry(id)).generation,1);
  assert.match(pool.calls.find(c=>c.sql.startsWith('UPDATE')).sql,/generation=generation\+1/);
  assert.equal(pool.calls.find(c=>c.sql.startsWith('INSERT INTO operations.outbox')).params[2],1);
});
test('device assignment must match employee site and DB details stay private',async()=>{
  const pool=fakePool(async()=>({rows:[{site_id:'other'}]}));
  await assert.rejects(handleBusiness(pool.client,{kind:'device.create'},{employeeId:id,siteId:id}),{code:'SITE_MISMATCH'});
  assert.equal(classify({code:'23505',detail:'sensitive'}).code,'DUPLICATE_RECORD');
  assert.equal(classify({code:'23503'}).permanent,true);assert.equal(classify({message:'sensitive'}).permanent,false);
  assert.doesNotMatch(JSON.stringify(classify({detail:'sensitive'})),/sensitive/);
});
test('migration rejects unsupported database and releases connection',async()=>{
  const pool=fakePool(async()=>({rows:[{version:150001}]}));
  await assert.rejects(migrate(pool),/PostgreSQL 16/);assert.equal(pool.releases,1);
});
test('migration rejects checksum drift without applying changed SQL',async()=>{
  const pool=fakePool(async sql=>({rows:sql.includes('server_version_num')?[{version:160001}]:sql.startsWith('SELECT checksum')?[{checksum:'wrong'}]:[]}));
  await assert.rejects(migrate(pool),/checksum changed/);assert.equal(pool.calls.some(c=>c.sql==='BEGIN'),false);assert.equal(pool.releases,1);
});
