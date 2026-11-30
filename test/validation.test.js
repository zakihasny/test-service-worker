import test from 'node:test';
import assert from 'node:assert/strict';
import { validate, date, idempotencyKey, cronKey, commandEnvelope, fingerprint } from '../src/validation.js';
import { config, parseDatabaseUrl } from '../src/config.js';
import { natsOptions, queueNames } from '../src/queue.js';
const id = 'ab8198b2-5339-4cae-850d-81e3e9d00a2b';
const env = { DATABASE_URL:'mysql://test:synthetic@localhost/operations_test', NATS_URL:'nats://test', API_TOKEN:'a'.repeat(32), CRON_SHARED_SECRET:'c'.repeat(32) };

test('configuration requires separate secrets and validates numeric limits', () => {
  assert.equal(config('web',env).port,80);
  assert.throws(() => config('web',{ ...env,API_TOKEN:'' }),/API_TOKEN/);
  assert.throws(() => config('web',{ ...env,CRON_SHARED_SECRET:env.API_TOKEN }),/differ/);
  assert.throws(() => config('worker',{ ...env,WORKER_CONCURRENCY:'0' }),/WORKER_CONCURRENCY/);
  assert.throws(() => config('web',{ ...env,PORT:'65536' }),/PORT/);
  assert.throws(() => config('worker',{ ...env,QUEUE_NAMESPACE:'a.>' }),/QUEUE_NAMESPACE/);
  assert.throws(() => config('unknown',env),/role/);
  assert.throws(() => config('web',{...env,API_TOKEN:'REPLACE_WITH_RANDOM_OPERATOR_TOKEN_AT_LEAST_32_CHARS'}),/placeholders/);
});
test('Cron and bootstrap only require their own dependencies', () => {
  assert.equal(config('cron',{ WEB_BASE_URL:'https://example.invalid', CRON_SHARED_SECRET:env.CRON_SHARED_SECRET }).databaseUrl,undefined);
  assert.equal(config('queue-setup',{NATS_URL:env.NATS_URL}).databaseUrl,undefined);
  assert.equal(config('migrate',{DATABASE_URL:env.DATABASE_URL}).natsUrl,undefined);
});
test('MySQL URLs require a database and keep TLS options explicit', () => {
  assert.deepEqual(parseDatabaseUrl('mysql://test:p%40ss@[::1]:53306/operations_test'),
    { host: '::1', port: 53306, user: 'test', password: 'p@ss', database: 'operations_test' });
  const options = config('migrate', { DATABASE_URL: env.DATABASE_URL, MYSQL_TLS: 'true', MYSQL_CA_FILE: 'fixture-ca.pem' });
  assert.equal(options.mysqlTls, true);
  assert.equal(options.mysqlCaFile, 'fixture-ca.pem');
  assert.equal(options.namespace, 'operations_mysql');
  assert.throws(() => config('migrate', { DATABASE_URL: env.DATABASE_URL, MYSQL_CA_FILE: 'fixture-ca.pem' }), /requires MYSQL_TLS/);
  for (const url of ['postgresql://test@localhost/app', 'mysql://test@localhost', 'mysql://test@localhost/app?ssl=false', 'mysql://test:%BAD@localhost/app']) {
    assert.throws(() => parseDatabaseUrl(url), { code: 'CONFIG_INVALID' });
  }
});
test('payload validation normalizes input and strips undeclared fields', () => {
  assert.deepEqual(validate('site.create',{ name:' Jakarta ',city:' DKI ',sql:'DROP' }),{name:'Jakarta',city:'DKI'});
  assert.equal(validate('employee.create',{fullName:'User',email:'USER@EXAMPLE.COM',title:'QA',siteId:id}).email,'user@example.com');
  assert.equal(validate('device.create',{assetTag:'QA1',name:'Laptop',siteId:id}).employeeId,null);
  assert.equal(validate('license.create',{issuer:'Test',sku:'A',expiryDate:'2026-10-01'}).siteId,null);
  assert.equal(validate('license.scan',{asOf:'2026-09-16'}).thresholdDays,30);
});
test('invalid dates, fields and jobs fail closed', () => {
  for (const value of ['2026-02-30','1999-01-01','2026-13-01','not-a-date']) assert.throws(()=>date(value));
  assert.equal(date('2028-02-29'),'2028-02-29');
  assert.throws(()=>validate('employee.create',{fullName:'User',email:'bad',title:'QA',siteId:id}));
  assert.throws(()=>validate('site.create',{name:'a\n',city:'b'}));
  assert.throws(()=>validate('device.create',{assetTag:'a',name:'x',siteId:'bad'}));
  assert.throws(()=>validate('license.scan',{asOf:'2026-09-16',thresholdDays:366}));
  assert.throws(()=>validate('site.create',[]));
  assert.throws(()=>validate('shell.exec',{}));
});
test('request idempotency and UTC Cron day keys are deterministic', () => {
  assert.equal(idempotencyKey('request-123'),'request-123');
  assert.throws(()=>idempotencyKey('short'));
  assert.throws(()=>idempotencyKey('key with spaces'));
  assert.equal(cronKey('license.scan','2026-09-16'),'cron:license.scan:2026-09-16');
  assert.throws(()=>cronKey('site.create','2026-09-16'));
  assert.equal(fingerprint('site.create',validate('site.create',{name:'x',city:' y '})),fingerprint('site.create',{name:'x',city:'y'}));
});
test('queue envelope cannot supply business payload or negative generation', () => {
  assert.deepEqual(commandEnvelope({jobId:id,generation:0,payload:{admin:true}}),{jobId:id,generation:0});
  for (const value of [-1,NaN,1.1,Number.MAX_SAFE_INTEGER+1]) assert.throws(()=>commandEnvelope({jobId:id,generation:value}));
});
test('NATS token, username/password, encoded credentials, IPv6 and TLS parse correctly', () => {
  assert.deepEqual(natsOptions('nats://secret%40token@message-neo-app:4222'),{servers:['message-neo-app:4222'],token:'secret@token'});
  assert.deepEqual(natsOptions('tls://user:p%3Ass@queue.example:4223'),{servers:['queue.example:4223'],user:'user',pass:'p:ss',tls:{}});
  assert.deepEqual(natsOptions('nats://[::1]:4222'),{servers:['[::1]:4222']});
  assert.deepEqual(natsOptions('nats://token@a,nats://b'),{servers:['a:4222','b:4222'],token:'token'});
  assert.equal(queueNames('ops_test').commands,'OPS_TEST_COMMANDS');
});
test('invalid NATS URLs fail without disclosing credentials', () => {
  for (const value of ['', 'https://private-secret@host', 'nats://a/path', 'nats://a?x=1', 'nats://bad%zz@a','nats://a,tls://b','nats://one@a,nats://two@b','nats://host:0','nats://host:65536']) {
    assert.throws(()=>natsOptions(value),error => !error.message.includes('private-secret'));
  }
  assert.throws(()=>queueNames('a.>'));
});
