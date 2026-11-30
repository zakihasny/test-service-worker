import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { createDatabase } from '../../src/db.js';
import { migrate } from '../../src/migrate.js';
import { Repository } from '../../src/repository.js';
import { Broker, setupQueue } from '../../src/queue.js';
import { relayOne } from '../../src/outbox.js';
import { processMessage } from '../../src/processor.js';
import { createApp } from '../../src/http.js';
import { trigger } from '../../src/cron.js';
import { prepareRuntime } from '../../src/startup.js';

const skip = process.env.RUN_INTEGRATION !== '1';
function fixtureOptions() {
  const redisUrl = process.env.TEST_REDIS_URL;
  const natsUrl = process.env.TEST_NATS_URL;
  assert.ok(redisUrl && natsUrl, 'Set TEST_REDIS_URL and TEST_NATS_URL');
  const redis = new URL(redisUrl);
  const loopback = ['127.0.0.1', 'localhost', '[::1]'];
  assert.ok(loopback.includes(redis.hostname) && redis.pathname === '/15', 'Use a disposable loopback Redis fixture with database 15');
  assert.ok(loopback.includes(new URL(natsUrl).hostname), 'Use a disposable loopback NATS fixture');
  const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
  return {
    redisUrl, natsUrl, redisKeyPrefix: 'operations_test_' + suffix, namespace: 'test_' + suffix,
    role: 'integration', maxAttempts: 3, apiToken: 'test_operator_' + randomUUID(), cronSecret: 'test_cron_' + randomUUID()
  };
}

test('isolated Redis 7.2 + JetStream + HTTP + Cron round trip',{
  skip, timeout:60000
},async t=>{
  const options = fixtureOptions();
  const db = createDatabase(options);
  const broker = new Broker(options);
  t.after(async () => { await broker.close(); db.close(); });
  await db.connect();
  assert.equal(await db.command(redis => redis.exists(db.keys.schema)), 0);
  await prepareRuntime({db,broker,options:{...options,runMigrationsOnStart:true,queueAutoSetup:true}});
  await migrate(db);
  const connection=await broker.ensure();await setupQueue(connection,options.namespace);await setupQueue(connection,options.namespace);
  const repo=new Repository(db,options);
  const server=createApp({repository:repo,options,health:async()=>({
    database:await db.command(redis=>redis.ping()).then(reply=>reply==='PONG',()=>false),
    queue:await broker.health().catch(()=>false)
  })});server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
  const base=`http://127.0.0.1:${server.address().port}`;
  assert.deepEqual(await fetch(base+'/health/ready').then(response=>response.json()), {database:true,queue:true});
  const consumer=await broker.client.consumers.get(broker.names.commands,broker.names.consumer);
  async function dispatch(kind,payload,key=randomUUID()) {
    const response=await fetch(`${base}/api/jobs`,{method:'POST',headers:{Authorization:`Bearer ${options.apiToken}`,'Content-Type':'application/json','Idempotency-Key':key},body:JSON.stringify({kind,payload})});
    assert.equal(response.status,202);return response.json();
  }
  async function finish(job) {
    while(await relayOne(db,broker)) { /* drain this test's pending outbox */ }
    const message=await consumer.next({expires:3000});assert.ok(message,'Expected a durable command');
    await processMessage(message,repo,()=>assert.fail('Valid command must not be quarantined'));
    await connection.flush();return repo.job(job.id);
  }
  const key=randomUUID();const jobs=await Promise.all([dispatch('site.create',{name:'Integration QA',city:'Jakarta'},key),dispatch('site.create',{name:'Integration QA',city:'Jakarta'},key)]);
  assert.equal(jobs[0].id,jobs[1].id);assert.equal(jobs.filter(j=>j.duplicate).length,1);
  await assert.rejects(repo.submit('site.create',{name:'Conflicting request',city:'Jakarta'},key), {code:'IDEMPOTENCY_CONFLICT'});
  const site=await finish(jobs[0]);assert.equal(site.status,'completed');assert.equal((await repo.process({jobId:site.id,generation:0})).status,'ignored');
  assert.equal((await repo.inventory('sites')).length,1);
  const employee=await finish(await dispatch('employee.create',{fullName:'Synthetic QA',email:'qa@example.invalid',title:'Tester',siteId:site.result.id}));assert.equal(employee.status,'completed');
  const device=await finish(await dispatch('device.create',{name:'Synthetic laptop',assetTag:'TEST-001',siteId:site.result.id,employeeId:employee.result.id}));assert.equal(device.status,'completed');
  assert.equal((await repo.inventory('employees'))[0].site, 'Integration QA');
  assert.equal((await repo.inventory('devices'))[0].employee, 'Synthetic QA');
  const mismatch=await finish(await dispatch('device.create',{name:'Mismatch',assetTag:'TEST-002',siteId:randomUUID(),employeeId:employee.result.id}));
  assert.equal(mismatch.events[0].details.code, 'SITE_MISMATCH');
  const failed=await finish(await dispatch('site.create',{name:'Integration QA',city:'Jakarta'}));assert.equal(failed.status,'failed');
  const dead=JSON.parse(await db.command(redis=>redis.hGet(db.keys.outbox, failed.id+':dead:0')));
  assert.equal(dead.channel,'dead');
  const retry=await repo.retry(failed.id);assert.equal(retry.generation,1);
  assert.equal((await repo.process({jobId:failed.id,generation:0})).status,'ignored');
  assert.equal((await finish(retry)).status,'failed');
  await finish(await dispatch('license.create',{issuer:'Synthetic vendor',sku:'TEST-LICENSE',expiryDate:'2026-09-20'}));
  assert.equal((await repo.inventory('licenses'))[0].site, null);
  const cronOptions={webUrl:base,cronSecret:options.cronSecret};
  const scan=await trigger(cronOptions,'license.scan','2026-09-16');assert.equal((await finish(scan)).result.alertsCreated,1);
  const rescan=await finish(await dispatch('license.scan',{asOf:'2026-09-16',thresholdDays:30}));
  assert.deepEqual(rescan.result,{matched:1,alertsCreated:0,asOf:'2026-09-16'});
  const duplicate=await trigger(cronOptions,'license.scan','2026-09-16');assert.equal(duplicate.id,scan.id);assert.equal(duplicate.duplicate,true);
  const report=await trigger(cronOptions,'report.generate','2026-09-16');assert.equal((await finish(report)).result.summary.employees,1);
  const emptyResponse=await fetch(`${base}/api/cron/report.generate`,{method:'POST',headers:{Authorization:`Bearer ${options.cronSecret}`}});
  assert.equal(emptyResponse.status,202);
  const emptyJob=await emptyResponse.json();
  const emptyResult=emptyJob.duplicate ? await repo.job(emptyJob.id) : await finish(emptyJob);
  assert.equal(emptyResult.status,'completed');assert.equal(emptyResult.result.summary.employees,1);
  assert.equal((await repo.overview()).counts.devices,1);
  assert.equal((await repo.overview()).alerts[0].days_remaining,4);
  assert.equal((await repo.overview()).counts.pending_outbox,0);
});

test('outbox claims survive relay failure and stale claim tokens cannot finalize', { skip, timeout: 10000 }, async t => {
  const options = fixtureOptions();
  const db = createDatabase(options);
  const other = createDatabase(options);
  t.after(() => { db.close(); other.close(); });
  await Promise.all([migrate(db), migrate(other)]);
  const repo = new Repository(db, options);
  const job = await repo.submit('site.create', { name: 'Leased site', city: 'Jakarta' }, randomUUID());
  const claim = (instance, token) => instance.run('outbox', { action: 'claim', token, leaseMs: 1000 });
  const first = randomUUID();
  const second = randomUUID();
  const { row } = await claim(db, first);
  assert.equal(row.job_id, job.id);
  assert.equal((await claim(other, second)).row, undefined);
  await sleep(1100);
  assert.equal((await claim(other, second)).row.id, row.id);
  const finish = token => other.run('outbox', { action: 'finish', id: row.id, token, sequence: 42, now: new Date().toISOString() });
  assert.deepEqual(await finish(first), { stored: false });
  assert.deepEqual(await finish(second), { stored: true });
  assert.equal((await repo.overview()).counts.pending_outbox, 0);

  const retryJob = await repo.submit('site.create', { name: 'Retried site', city: 'Jakarta' }, randomUUID());
  assert.equal(await relayOne(db, { async publish() { throw new Error('Fixture outage'); } }), false);
  assert.equal((await claim(other, randomUUID())).row, undefined);
  const pending = JSON.parse(await db.command(redis => redis.hGet(db.keys.outbox, retryJob.id+':commands:0')));
  assert.equal(pending.attempts, 1);
  assert.equal(pending.published_at, undefined);

  const runFailure = () => db.run('process', {
    id: retryJob.id, generation: 0, now: new Date().toISOString(), maxAttempts: 2,
    failure: { permanent: false, code: 'PROCESSING_ERROR', message: 'Synthetic business failure' }
  }, retryJob.id);
  assert.deepEqual(await runFailure(), { status: 'retry', delayMs: 2000 });
  assert.deepEqual(await runFailure(), { status: 'failed', delayMs: 4000 });
  const terminal = await repo.job(retryJob.id);
  assert.equal(terminal.attempts, 2);
  assert.deepEqual(terminal.events.map(event => event.event), ['failed', 'retry', 'queued']);
  assert.equal(await db.command(redis => redis.hExists(db.keys.outbox, retryJob.id+':dead:0')), 1);
});

test('a license added during scan preparation causes a retry with no partial alerts', { skip, timeout: 10000 }, async t => {
  const options = fixtureOptions();
  const db = createDatabase(options);
  t.after(() => db.close());
  await migrate(db);
  const repo = new Repository(db, options);
  const payload = { asOf: '2026-11-30', thresholdDays: 30 };
  const scan = await repo.submit('license.scan', payload, randomUUID());
  const oldSnapshot = await repo.scanCandidates(payload);
  const license = await repo.submit('license.create', {
    issuer: 'Synthetic vendor', sku: 'SCAN-RACE', expiryDate: '2026-11-29'
  }, randomUUID());
  await repo.process({ jobId: license.id, generation: 0 });

  const changed = await db.run('process', {
    id: scan.id, generation: 0, now: new Date().toISOString(), payload,
    maxAttempts: options.maxAttempts, ...oldSnapshot
  }, scan.id);
  assert.deepEqual(changed, { status: 'retry', delayMs: 2000 });
  assert.deepEqual((await repo.overview()).alerts, []);
  const completed = await repo.process({ jobId: scan.id, generation: 0 });
  assert.deepEqual(completed.result, { matched: 1, alertsCreated: 1, asOf: payload.asOf });
  assert.equal((await repo.job(scan.id)).attempts, 2);
  assert.equal((await repo.overview()).alerts[0].days_remaining, -1);
});
