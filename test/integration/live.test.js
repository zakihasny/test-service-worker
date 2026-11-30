import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createPool } from '../../src/db.js';
import { migrate } from '../../src/migrate.js';
import { Repository } from '../../src/repository.js';
import { Broker, setupQueue } from '../../src/queue.js';
import { relayOne } from '../../src/outbox.js';
import { processMessage } from '../../src/processor.js';
import { createApp } from '../../src/http.js';
import { trigger } from '../../src/cron.js';
import { prepareRuntime } from '../../src/startup.js';

test('isolated MySQL 8.0 + JetStream + HTTP + Cron round trip',{
  skip:process.env.RUN_INTEGRATION!=='1', timeout:60000
},async t=>{
  const databaseUrl=process.env.TEST_DATABASE_URL;
  assert.ok(databaseUrl && process.env.TEST_NATS_URL,'Set TEST_DATABASE_URL and TEST_NATS_URL');
  const url = new URL(databaseUrl);
  const loopback = ['127.0.0.1', 'localhost', '[::1]'];
  assert.equal(url.protocol, 'mysql:');
  assert.ok(loopback.includes(url.hostname) && loopback.includes(new URL(process.env.TEST_NATS_URL).hostname), 'Use disposable loopback fixtures');
  assert.match(url.pathname,/^\/operations_test(?:_[a-z0-9_]+)?$/,'Refusing a database without an operations_test name');
  const options={databaseUrl,natsUrl:process.env.TEST_NATS_URL,namespace:`test_${randomUUID().replaceAll('-','').slice(0,12)}`,role:'integration',poolMax:5,maxAttempts:3,apiToken:'test_operator_'+randomUUID(),cronSecret:'test_cron_'+randomUUID()};
  const pool=createPool(options);const broker=new Broker(options);
  t.after(async()=>{await broker.close();await pool.end();});
  const tables = () => pool.query('SELECT TABLE_NAME AS name FROM information_schema.tables WHERE TABLE_SCHEMA = DATABASE()');
  assert.deepEqual((await tables()).rows, [], 'Use an empty isolated test database');
  await t.test('partially applied DDL can resume', async t => {
    const directory = await mkdtemp(path.join(tmpdir(), 'operations-mysql-test-'));
    const file = path.join(directory, '001_partial.sql');
    const migration = await readFile(new URL('../../migrations/001_initial.sql', import.meta.url), 'utf8');
    const first = migration.split(/^-- next-statement\s*$/m)[0];
    await writeFile(file, first + '\n-- next-statement\nSELECT * FROM missing_fixture_table;\n');
    t.after(async () => { await unlink(file); await rmdir(directory); });
    await assert.rejects(migrate(pool, { directory: pathToFileURL(directory + path.sep) }), { code: 'ER_NO_SUCH_TABLE' });
    assert.deepEqual((await pool.query('SELECT version FROM schema_migrations')).rows, []);
    assert.ok((await tables()).rows.some(row => row.name === 'sites'));
  });
  await prepareRuntime({pool,broker,options:{...options,runMigrationsOnStart:true,queueAutoSetup:true}});
  await Promise.all([migrate(pool), migrate(pool)]);
  assert.deepEqual((await pool.query('SELECT version FROM schema_migrations')).rows, [{ version: '001' }]);
  const connection=await broker.ensure();await setupQueue(connection,options.namespace);await setupQueue(connection,options.namespace);
  const repo=new Repository(pool,options);
  const server=createApp({repository:repo,options});server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();}));
  const base=`http://127.0.0.1:${server.address().port}`;
  const consumer=await broker.client.consumers.get(broker.names.commands,broker.names.consumer);
  async function dispatch(kind,payload,key=randomUUID()) {
    const response=await fetch(`${base}/api/jobs`,{method:'POST',headers:{Authorization:`Bearer ${options.apiToken}`,'Content-Type':'application/json','Idempotency-Key':key},body:JSON.stringify({kind,payload})});
    assert.equal(response.status,202);return response.json();
  }
  async function finish(job) {
    while(await relayOne(pool,broker)) { /* drain this test's pending outbox */ }
    const message=await consumer.next({expires:3000});assert.ok(message,'Expected a durable command');
    await processMessage(message,repo,()=>assert.fail('Valid command must not be quarantined'));
    await connection.flush();return repo.job(job.id);
  }
  const key=randomUUID();const jobs=await Promise.all([dispatch('site.create',{name:'Integration QA',city:'Jakarta'},key),dispatch('site.create',{name:'Integration QA',city:'Jakarta'},key)]);
  assert.equal(jobs[0].id,jobs[1].id);assert.equal(jobs.filter(j=>j.duplicate).length,1);
  await assert.rejects(repo.submit('site.create', { name: 'Conflicting site', city: 'Jakarta' }, key), { code: 'IDEMPOTENCY_CONFLICT' });
  const site=await finish(jobs[0]);assert.equal(site.status,'completed');assert.equal((await repo.process({jobId:site.id,generation:0})).status,'ignored');
  assert.equal((await repo.inventory('sites')).length,1);
  assert.equal((await repo.job(site.id.toUpperCase())).id, site.id);
  assert.match(site.createdAt.toISOString(), /Z$/);
  const employee=await finish(await dispatch('employee.create',{fullName:'Synthetic QA',email:'qa@example.invalid',title:'Tester',siteId:site.result.id}));assert.equal(employee.status,'completed');
  const device=await finish(await dispatch('device.create',{name:'Synthetic laptop',assetTag:'TEST-001',siteId:site.result.id,employeeId:employee.result.id}));assert.equal(device.status,'completed');
  assert.equal((await repo.inventory('employees'))[0].site, 'Integration QA');
  assert.equal((await repo.inventory('devices'))[0].employee, 'Synthetic QA');
  const badDevice = await finish(await dispatch('device.create', {
    name: 'Invalid assignment', assetTag: 'TEST-002', siteId: randomUUID(), employeeId: employee.result.id
  }));
  assert.equal(badDevice.events[0].details.code, 'SITE_MISMATCH');
  const missingSite = await finish(await dispatch('employee.create', {
    fullName: 'Missing reference', email: 'missing@example.invalid', title: 'Tester', siteId: randomUUID()
  }));
  assert.equal(missingSite.events[0].details.code, 'REFERENCE_NOT_FOUND');
  await assert.rejects(pool.query("UPDATE jobs SET status = 'invalid' WHERE id = ?", [site.id]), { code: 'ER_CHECK_CONSTRAINT_VIOLATED' });
  const failed=await finish(await dispatch('site.create',{name:'Integration QA',city:'Jakarta'}));assert.equal(failed.status,'failed');
  const dead=(await pool.query("SELECT channel, payload FROM outbox WHERE job_id = ? AND channel = 'dead'",[failed.id])).rows;
  assert.equal(dead.length,1);
  assert.equal(dead[0].payload.errorCode, 'DUPLICATE_RECORD');
  const retry=await repo.retry(failed.id);assert.equal(retry.generation,1);
  assert.equal((await repo.process({jobId:failed.id,generation:0})).status,'ignored');
  assert.equal((await finish(retry)).status,'failed');
  await finish(await dispatch('license.create',{issuer:'Synthetic vendor',sku:'TEST-LICENSE',expiryDate:'2026-09-20'}));
  assert.equal((await repo.inventory('licenses'))[0].expiry_date, '2026-09-20');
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
  const overview = await repo.overview();
  assert.equal(overview.alerts[0].as_of, '2026-09-16');
  assert.equal(overview.alerts[0].days_remaining, 4);
  assert.equal(overview.counts.pending_outbox, 0);

  await t.test('parallel relays lock separate rows', async () => {
    const first = await dispatch('site.create',{name:'Relay QA A',city:'Jakarta'});
    const second = await dispatch('site.create',{name:'Integration qa',city:'Jakarta'});
    let entered, release, secondJobId;
    const selected = new Promise(resolve => { entered = resolve; });
    const resume = new Promise(resolve => { release = resolve; });
    const relaying = relayOne(pool, { async publish(row) {
      entered(row.job_id);
      await resume;
      return broker.publish(row);
    } });
    try {
      assert.equal(await Promise.race([selected, relaying]), first.id);
      assert.equal(await relayOne(pool, { async publish(row) {
        secondJobId = row.job_id;
        return broker.publish(row);
      } }), true);
      assert.equal(secondJobId, second.id);
    } finally { release(); await relaying; }
    const sent = await pool.query('SELECT job_id, stream_sequence FROM outbox WHERE job_id IN (?, ?) ORDER BY id', [first.id, second.id]);
    assert.equal(sent.rows.length, 2);
    assert.ok(sent.rows.every(row => Number(row.stream_sequence) > 0));
    for (let i = 0; i < 2; i++) {
      const message = await consumer.next({ expires: 3000 });
      assert.ok(message);
      await processMessage(message, repo, () => assert.fail('Valid command must not be quarantined'));
    }
    assert.equal((await repo.job(first.id)).status, 'completed');
    assert.equal((await repo.job(second.id)).status, 'completed');
  });
  console.log(`Integration fixtures retained in isolated database; queue namespace: ${options.namespace}`);
});
