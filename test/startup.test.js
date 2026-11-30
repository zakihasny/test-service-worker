import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { appRole, boolean, config } from '../src/config.js';
import { prepareRuntime } from '../src/startup.js';
import { startupDiagnostic } from '../src/log.js';

const env = { DATABASE_URL:'mysql://test:synthetic@localhost/operations_test', NATS_URL:'nats://test', API_TOKEN:'test-api-only-'.repeat(3), CRON_SHARED_SECRET:'test-cron-only-'.repeat(3) };
function fixture(options = {}) {
  const calls = [], pool = {}, connection = {};
  const context = { pool, options:{ namespace:'ops_test', ...options }, broker:{ensure:async()=>{calls.push('connect');return connection;}} };
  const tasks = {
    migrate:async value=>{assert.equal(value,pool);calls.push('migrate');},
    assertSchema:async value=>{assert.equal(value,pool);calls.push('schema');},
    setupQueue:async(value,namespace)=>{assert.equal(value,connection);assert.equal(namespace,'ops_test');calls.push('queue');},
    log:()=>{}
  };
  return { calls, context, tasks };
}
test('APP_ROLE allows only fixed web/worker entrypoints, default web',()=>{
  assert.equal(appRole({}),'web');
  for (const role of ['web','worker']) assert.equal(appRole({APP_ROLE:role}),role);
  for (const role of ['', 'cron', 'migrate', '../web.js', 'worker;echo unsafe']) assert.throws(()=>appRole({APP_ROLE:role}),{code:'CONFIG_INVALID'});
});
test('bootstrap is opt-in with strict booleans and role-scoped dependencies',()=>{
  for (const role of ['web','worker']) {
    const defaults = config(role,env);
    assert.equal(defaults.runMigrationsOnStart,false);assert.equal(defaults.queueAutoSetup,false);
    const enabled = config(role,{...env,RUN_MIGRATIONS_ON_START:'true',QUEUE_AUTO_SETUP:'true'});
    assert.equal(enabled.runMigrationsOnStart,true);assert.equal(enabled.queueAutoSetup,true);
    assert.equal(config(role,{...env,RUN_MIGRATIONS_ON_START:'false',QUEUE_AUTO_SETUP:'false'}).queueAutoSetup,false);
    for (const name of ['RUN_MIGRATIONS_ON_START','QUEUE_AUTO_SETUP']) {
      for (const value of ['', 'yes', '1', 'TRUE', ' true ']) assert.throws(()=>config(role,{...env,[name]:value}),{code:'CONFIG_INVALID'});
    }
  }
  assert.equal(boolean(undefined,'FLAG'),false);
  assert.equal(config('worker',{DATABASE_URL:env.DATABASE_URL,NATS_URL:env.NATS_URL}).apiToken,undefined);
});
test('runtime without bootstrap never performs DDL or queue management',async()=>{
  const f=fixture();await prepareRuntime(f.context,f.tasks);assert.deepEqual(f.calls,['schema']);
});
test('runtime orders migration, schema validation and queue bootstrap',async()=>{
  const f=fixture({runMigrationsOnStart:true,queueAutoSetup:true});
  await prepareRuntime(f.context,f.tasks);assert.deepEqual(f.calls,['migrate','schema','connect','queue']);
});
test('bootstrap flags are independent',async()=>{
  for (const [options,expected] of [[{runMigrationsOnStart:true},['migrate','schema']],[{queueAutoSetup:true},['schema','connect','queue']]]) {
    const f=fixture(options);await prepareRuntime(f.context,f.tasks);assert.deepEqual(f.calls,expected);
  }
});
test('bootstrap aborts on failure without advancing to later stages',async()=>{
  for (const stage of ['migrate','assertSchema','setupQueue']) {
    const f=fixture({runMigrationsOnStart:true,queueAutoSetup:true});const failure=Object.assign(Error('private-url'),{code:'ER_ACCESS_DENIED_ERROR'});
    f.tasks[stage]=async()=>{throw failure;};
    await assert.rejects(prepareRuntime(f.context,f.tasks),error=>error===failure);
    assert.deepEqual(f.calls,stage==='migrate'?[]:stage==='assertSchema'?['migrate']:['migrate','schema','connect']);
  }
});
test('startup diagnostic is actionable without exposing raw errors',()=>{
  const failure=Object.assign(Error('mysql://private-secret@db/app'),{code:'ER_ACCESS_DENIED_ERROR',detail:'private-detail'});
  const diagnostic=startupDiagnostic(failure);
  assert.equal(diagnostic.code,'ER_ACCESS_DENIED_ERROR');assert.match(diagnostic.hint,/DATABASE_URL/);
  assert.doesNotMatch(JSON.stringify(diagnostic),/private-secret|private-detail/);
  assert.equal(startupDiagnostic({code:'private://secret'}).code,'INTERNAL_ERROR');
  for (const code of ['CONFIG_INVALID','SCHEMA_MISSING','DATABASE_VERSION','MIGRATION_CHECKSUM','QUEUE_INCOMPATIBLE','10059','10014']) assert.ok(startupDiagnostic({code}).hint);
});
test('real dispatcher selects roles and fails safely before opening connections on missing config',()=>{
  const entry=fileURLToPath(new URL('../src/start.js',import.meta.url));
  for (const [role,event] of [['web','web_start_failed'],['worker','worker_failed'],['invalid','service_start_failed'],[undefined,'web_start_failed']]) {
    const childEnv={...process.env,DATABASE_URL:'',NATS_URL:'',API_TOKEN:'',CRON_SHARED_SECRET:''};
    if (role===undefined) delete childEnv.APP_ROLE;else childEnv.APP_ROLE=role;
    const child=spawnSync(process.execPath,[entry],{env:childEnv,encoding:'utf8',timeout:10000});
    assert.equal(child.error,undefined);assert.equal(child.status,1);assert.equal(child.stderr,'');
    const output=JSON.parse(child.stdout.trim());assert.equal(output.event,event);assert.equal(output.code,'CONFIG_INVALID');
  }
});
