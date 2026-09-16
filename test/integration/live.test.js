import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createPool } from '../../src/db.js';
import { migrate } from '../../src/migrate.js';
import { Repository } from '../../src/repository.js';
import { Broker, setupQueue } from '../../src/queue.js';
import { relayOne } from '../../src/outbox.js';
import { processMessage } from '../../src/processor.js';
import { createApp } from '../../src/http.js';
import { trigger } from '../../src/cron.js';
import { prepareRuntime } from '../../src/startup.js';

test('isolated PostgreSQL 16 + JetStream + HTTP + Cron round trip',{
  skip:process.env.RUN_INTEGRATION!=='1', timeout:60000
},async t=>{
  const databaseUrl=process.env.TEST_DATABASE_URL;
  assert.ok(databaseUrl && process.env.TEST_NATS_URL,'Set TEST_DATABASE_URL and TEST_NATS_URL');
  assert.match(new URL(databaseUrl).pathname,/^\/operations_test(?:_[a-z0-9_]+)?$/,'Refusing a database without an operations_test name');
  const options={databaseUrl,natsUrl:process.env.TEST_NATS_URL,namespace:`test_${randomUUID().replaceAll('-','').slice(0,12)}`,role:'integration',poolMax:5,maxAttempts:3,apiToken:'test_operator_'+randomUUID(),cronSecret:'test_cron_'+randomUUID()};
  const pool=createPool(options);const broker=new Broker(options);
  t.after(async()=>{await broker.close();await pool.end();});
  assert.equal((await pool.query("SELECT to_regnamespace('operations') AS schema")).rows[0].schema,null,'Use a fresh isolated database: existing operations schema is never removed by tests');
  await prepareRuntime({pool,broker,options:{...options,runMigrationsOnStart:true,queueAutoSetup:true}});
  await migrate(pool);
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
  const site=await finish(jobs[0]);assert.equal(site.status,'completed');assert.equal((await repo.process({jobId:site.id,generation:0})).status,'ignored');
  assert.equal((await repo.inventory('sites')).length,1);
  const employee=await finish(await dispatch('employee.create',{fullName:'Synthetic QA',email:'qa@example.invalid',title:'Tester',siteId:site.result.id}));assert.equal(employee.status,'completed');
  const device=await finish(await dispatch('device.create',{name:'Synthetic laptop',assetTag:'TEST-001',siteId:site.result.id,employeeId:employee.result.id}));assert.equal(device.status,'completed');
  const failed=await finish(await dispatch('site.create',{name:'Integration QA',city:'Jakarta'}));assert.equal(failed.status,'failed');
  const dead=(await pool.query("SELECT channel FROM operations.outbox WHERE job_id=$1 AND channel='dead'",[failed.id])).rows;assert.equal(dead.length,1);
  const retry=await repo.retry(failed.id);assert.equal(retry.generation,1);
  assert.equal((await repo.process({jobId:failed.id,generation:0})).status,'ignored');
  assert.equal((await finish(retry)).status,'failed');
  await finish(await dispatch('license.create',{issuer:'Synthetic vendor',sku:'TEST-LICENSE',expiryDate:'2026-09-20'}));
  const cronOptions={webUrl:base,cronSecret:options.cronSecret};
  const scan=await trigger(cronOptions,'license.scan','2026-09-16');assert.equal((await finish(scan)).result.alertsCreated,1);
  const duplicate=await trigger(cronOptions,'license.scan','2026-09-16');assert.equal(duplicate.id,scan.id);assert.equal(duplicate.duplicate,true);
  const report=await trigger(cronOptions,'report.generate','2026-09-16');assert.equal((await finish(report)).result.summary.employees,1);
  const emptyResponse=await fetch(`${base}/api/cron/report.generate`,{method:'POST',headers:{Authorization:`Bearer ${options.cronSecret}`}});
  assert.equal(emptyResponse.status,202);
  const emptyJob=await emptyResponse.json();
  const emptyResult=emptyJob.duplicate ? await repo.job(emptyJob.id) : await finish(emptyJob);
  assert.equal(emptyResult.status,'completed');assert.equal(emptyResult.result.summary.employees,1);
  assert.equal((await repo.overview()).counts.devices,1);
  console.log(`Integration fixtures retained in isolated database; queue namespace: ${options.namespace}`);
});
