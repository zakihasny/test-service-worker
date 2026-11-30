import test from 'node:test';
import assert from 'node:assert/strict';
import { relayOne } from '../src/outbox.js';
import { verifyServer } from '../src/db.js';
import { assertSchema, migrate } from '../src/migrate.js';
import { Repository } from '../src/repository.js';

const id = 'ab8198b2-5339-4cae-850d-81e3e9d00a2b';
const version = 'redis_version:7.2.17\r\n';
const standalone = 'cluster_enabled:0\r\n';
const database = (server, cluster, run) => ({
  connect: async () => {}, run, keys: { schema: 'schema' },
  command: work => work({ info: section => ({ server, cluster })[section], hGetAll: () => ({}) })
});

test('Redis version check allows 7.2 patches and rejects other series and Cluster', async () => {
  await verifyServer(database(version, standalone));
  for (const [server, cluster] of [['redis_version:8.2.0\n', standalone], [version, 'cluster_enabled:1\n']]) {
    await assert.rejects(verifyServer(database(server, cluster)), { code: 'DATABASE_VERSION' });
  }
});

test('schema gate requires explicit initialization and migration rejects checksum drift', async () => {
  const db = database(version, standalone, async (name, args) => {
    assert.equal(name, 'bootstrap');
    assert.equal(args.version, '001');
    assert.match(args.checksum, /^[a-f0-9]{64}$/);
    return { version: '001', checksum: 'changed' };
  });
  await assert.rejects(assertSchema(db), { code: 'SCHEMA_MISSING' });
  await assert.rejects(migrate(db), { code: 'MIGRATION_CHECKSUM' });
});

test('outbox relay stores the JetStream sequence only after PubAck', async () => {
  const calls = [];
  const row = { id: id + ':commands:0' };
  const db = { async run(name, parameters) {
    assert.equal(name, 'outbox');
    calls.push(parameters);
    return parameters.action === 'claim' ? { row } : { stored: true };
  } };
  const broker = { async publish(value) {
    assert.equal(value, row);
    assert.equal(calls.length, 1);
    return { seq: 42 };
  } };
  assert.equal(await relayOne(db, broker), true);
  assert.equal(calls[0].leaseMs, 30000);
  assert.equal(calls[1].token, calls[0].token);
  assert.equal(calls[1].sequence, 42);
});

test('failed or missing acknowledgements reschedule and a lost claim cannot report success', async () => {
  for (const failure of [true, false]) {
    const db = { async run(_, parameters) {
      if (parameters.action === 'claim') return { row: { id } };
      assert.equal(parameters.sequence, failure ? undefined : 42);
      return { stored: false };
    } };
    assert.equal(await relayOne(db, { async publish() {
      if (failure) throw new Error('Queue unreachable');
      return { seq: 42 };
    } }), false);
  }
});

test('infrastructure failures propagate for broker retry without recording a job failure', async () => {
  const unavailable = new Error('Redis not ready');
  const db = { keys: { jobs: 'jobs' }, command: async () => { throw unavailable; } };
  await assert.rejects(new Repository(db).process({ jobId: id, generation: 0 }), unavailable);
});

test('license scans page by expiry and clamp the maximum date', async () => {
  const entries = Array.from({ length: 200 }, (_, index) => '9999-12-31:' + String(index).padStart(3, '0'));
  const commands = [];
  const db = {
    keys: { licenseExpiry: 'expiry' },
    command: work => work({
      zCard: () => entries.length,
      sendCommand: command => { commands.push(command); return commands.length === 1 ? entries : []; }
    })
  };
  const { candidates, licenseRevision } = await new Repository(db).scanCandidates({ asOf: '9999-12-30', thresholdDays: 30 });
  assert.equal(licenseRevision, 200);
  assert.equal(candidates.length, 200);
  assert.equal(candidates[0].days, 1);
  assert.equal(commands[0][3], '[9999-12-31;');
  assert.equal(commands[1][2], '(' + entries.at(-1));
});
