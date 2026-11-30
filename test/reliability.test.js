import test from 'node:test';
import assert from 'node:assert/strict';
import { assertSchema, assertVersion, transaction } from '../src/db.js';
import { relayOne } from '../src/outbox.js';
import { Repository, classify, handleBusiness } from '../src/repository.js';
import { fingerprint } from '../src/validation.js';
import { migrate } from '../src/migrate.js';

const id = 'ab8198b2-5339-4cae-850d-81e3e9d00a2b';
const runningServer = { version: '8.0.46', database_name: 'operations_test' };
function fakePool(handler = async () => ({ rows: [] })) {
  const calls = [];
  let releases = 0, destroyed = 0;
  const client = {
    query: async (sql, params) => { calls.push({ sql, params }); return handler(sql, params); },
    release: () => { releases++; },
    destroy: () => { destroyed++; }
  };
  return {
    calls, client, get releases() { return releases; }, get destroyed() { return destroyed; },
    connect: async () => client, query: client.query
  };
}

test('transaction initializes isolation, commits and releases one connection', async () => {
  const pool = fakePool();
  assert.equal(await transaction(pool, async client => {
    assert.equal(client, pool.client);
    await client.query('BUSINESS');
    return 7;
  }), 7);
  assert.deepEqual(pool.calls.map(call => call.sql), ['SET TRANSACTION ISOLATION LEVEL READ COMMITTED', 'START TRANSACTION', 'BUSINESS', 'COMMIT']);
  assert.equal(pool.releases, 1);
});

test('transaction rolls back business failures and discards an uncertain commit connection', async () => {
  const business = fakePool();
  const cause = new Error('test');
  await assert.rejects(transaction(business, async () => { throw cause; }), cause);
  assert.equal(business.calls.at(-1).sql, 'ROLLBACK');
  assert.equal(business.destroyed, 0);
  const uncertain = fakePool(async sql => { if (sql === 'COMMIT') throw cause; return { rows: [] }; });
  await assert.rejects(transaction(uncertain, async () => {}), { code: 'COMMIT_UNCERTAIN' });
  assert.equal(uncertain.calls.at(-1).sql, 'COMMIT');
  assert.equal(uncertain.destroyed, 1);
});

test('outbox skips locked rows and marks delivered after JetStream PubAck', async () => {
  const row = { id: '1', job_id: id, generation: 0, channel: 'commands', payload: { jobId: id, generation: 0 }, attempts: 0 };
  const pool = fakePool(async sql => ({ rows: sql.startsWith('SELECT') ? [row] : [] }));
  const broker = { publish: async value => {
    assert.equal(value, row);
    assert.equal(pool.calls.some(call => call.sql.startsWith('UPDATE')), false);
    return { seq: 42 };
  } };
  assert.equal(await relayOne(pool, broker), true);
  assert.deepEqual(pool.calls.find(call => call.sql.includes('published_at =')).params, ['42', '1']);
  assert.equal(pool.calls.at(-1).sql, 'COMMIT');
  assert.match(pool.calls.find(call => call.sql.startsWith('SELECT')).sql, /SKIP LOCKED/);
});

test('outbox reschedules without a PubAck', async () => {
  for (const broker of [{ publish: async () => { throw new Error('fixture outage'); } }, { publish: async () => ({}) }]) {
    const pool = fakePool(async sql => ({ rows: sql.startsWith('SELECT') ? [{ id: '1', attempts: 99 }] : [] }));
    assert.equal(await relayOne(pool, broker), false);
    assert.equal(pool.calls.some(call => call.sql.includes('published_at =')), false);
    assert.deepEqual(pool.calls.find(call => call.sql.startsWith('UPDATE')).params, [60, '1']);
    assert.equal(pool.calls.at(-1).sql, 'COMMIT');
  }
});

test('new job, outbox and event share one commit', async () => {
  const payload = { name: 'QA', city: 'Jakarta' };
  let job;
  const pool = fakePool(async (sql, params) => {
    if (sql.startsWith('INSERT INTO jobs')) job = { id: params[0], kind: params[1], fingerprint: params[3], status: 'queued', attempts: 0, generation: 0, payload };
    return { rows: sql.startsWith('SELECT * FROM jobs') ? [job] : [] };
  });
  const result = await new Repository(pool).submit('site.create', payload, 'request-123');
  assert.equal(result.id, job.id);
  assert.equal(result.duplicate, false);
  assert.equal(result.payload, undefined);
  assert.match(pool.calls.at(-3).sql, /^INSERT INTO outbox/);
  assert.match(pool.calls.at(-2).sql, /^INSERT INTO job_events/);
  assert.equal(pool.calls.at(-1).sql, 'COMMIT');
});

test('duplicate uses stored job and conflicting payload rolls back', async () => {
  const payload = { name: 'QA', city: 'Jakarta' };
  const job = { id, status: 'queued', fingerprint: fingerprint('site.create', payload) };
  const pool = fakePool(async sql => ({ rows: sql.startsWith('SELECT * FROM jobs') ? [job] : [] }));
  const repo = new Repository(pool);
  assert.equal((await repo.submit('site.create', payload, 'request-123')).duplicate, true);
  assert.equal(pool.calls.some(call => call.sql.startsWith('INSERT INTO outbox')), false);
  await assert.rejects(repo.submit('site.create', { ...payload, name: 'Different' }, 'request-123'), { code: 'IDEMPOTENCY_CONFLICT' });
  assert.equal(pool.calls.at(-1).sql, 'ROLLBACK');
});

test('redelivered or stale jobs produce no business writes', async () => {
  for (const job of [{ id, generation: 0, status: 'completed' }, { id, generation: 1, status: 'queued' }]) {
    const pool = fakePool(async sql => ({ rows: sql.startsWith('SELECT *') ? [job] : [] }));
    assert.equal((await new Repository(pool).process({ jobId: id, generation: 0 })).status, 'ignored');
    assert.equal(pool.calls.some(call => /^(INSERT|UPDATE)/.test(call.sql)), false);
  }
});

test('transient business failures respect the retry limit', async () => {
  for (const attempts of [0, 4]) {
    const job = { id, kind: 'site.create', payload: { name: 'QA', city: 'Jakarta' }, generation: 0, status: 'queued', attempts };
    const pool = fakePool(async sql => {
      if (sql.startsWith('INSERT INTO sites')) throw Object.assign(new Error('fixture deadlock'), { code: 'ER_LOCK_DEADLOCK' });
      return { rows: sql.startsWith('SELECT *') ? [job] : [] };
    });
    const terminal = attempts === 4;
    assert.deepEqual(await new Repository(pool, { maxAttempts: 5 }).process({ jobId: id, generation: 0 }),
      { status: terminal ? 'failed' : 'retry', delayMs: 1000 * 2 ** (attempts + 1) });
    assert.equal(pool.calls.find(call => call.sql.startsWith('INSERT INTO outbox'))?.params[1], terminal ? 'dead' : undefined);
    assert.equal(pool.calls.filter(call => call.sql === 'ROLLBACK').length, 1);
    assert.equal(pool.calls.at(-1).sql, 'COMMIT');
  }
});

test('database outage propagates to the worker without persisting a business attempt', async () => {
  const error = Object.assign(new Error('fixture outage'), { code: 'PROTOCOL_CONNECTION_LOST' });
  const pool = fakePool(async sql => { if (sql.startsWith('SELECT')) throw error; return { rows: [] }; });
  await assert.rejects(new Repository(pool).process({ jobId: id, generation: 0 }), error);
  assert.equal(pool.calls.filter(call => call.sql.startsWith('SELECT')).length, 1);
  assert.equal(pool.calls.at(-1).sql, 'ROLLBACK');
});

test('manual retry increments generation and enqueues a new command', async () => {
  const job = { id, kind: 'site.create', status: 'failed', generation: 0, result: { stale: true }, error_message: 'old' };
  const pool = fakePool(async sql => ({ rows: sql.startsWith('SELECT *') ? [job] : [] }));
  const result = await new Repository(pool).retry(id.toUpperCase());
  assert.equal(result.generation, 1);
  assert.equal(result.error, null);
  assert.equal(result.result, null);
  assert.deepEqual(pool.calls.find(call => call.sql.startsWith('UPDATE')).params, [id]);
  assert.equal(pool.calls.find(call => call.sql.startsWith('INSERT INTO outbox')).params[2], 1);
});

test('device assignment and MySQL constraint errors retain safe application codes', async () => {
  const pool = fakePool(async () => ({ rows: [{ site_id: 'other' }] }));
  await assert.rejects(handleBusiness(pool.client, { kind: 'device.create' }, { employeeId: id, siteId: id }), { code: 'SITE_MISMATCH' });
  assert.equal(classify({ code: 'ER_DUP_ENTRY', detail: 'sensitive' }).code, 'DUPLICATE_RECORD');
  assert.equal(classify({ code: 'ER_NO_REFERENCED_ROW_2' }).code, 'REFERENCE_NOT_FOUND');
  assert.equal(classify({ code: 'ER_CHECK_CONSTRAINT_VIOLATED' }).code, 'INVALID_DATA');
  assert.equal(classify({ code: 'ER_LOCK_WAIT_TIMEOUT' }).permanent, false);
  assert.doesNotMatch(JSON.stringify(classify({ detail: 'sensitive' })), /sensitive/);
});

test('version gate requires a patch with enforced CHECK constraints within MySQL 8.0', async () => {
  assert.equal(await assertVersion(fakePool(async () => ({ rows: [runningServer] }))), 'operations_test');
  for (const version of ['8.0.15', '8.4.13', '8.0.46-MariaDB', '11.4.13-MariaDB']) {
    const pool = fakePool(async () => ({ rows: [{ ...runningServer, version }] }));
    await assert.rejects(migrate(pool), { code: 'DATABASE_VERSION' });
    assert.equal(pool.releases, 1);
    assert.equal(pool.calls.length, 1);
  }
});

test('startup requires an initialized schema', async () => {
  const pool = fakePool(async sql => {
    if (sql.includes('VERSION()')) return { rows: [runningServer] };
    throw Object.assign(new Error('Missing test schema'), { code: 'ER_NO_SUCH_TABLE' });
  });
  await assert.rejects(assertSchema(pool), { code: 'SCHEMA_MISSING' });
});

test('migration rejects checksum drift and releases the database-local lock', async () => {
  const pool = fakePool(async sql => {
    if (sql.includes('VERSION()')) return { rows: [runningServer] };
    if (sql.includes('GET_LOCK')) return { rows: [{ acquired: 1 }] };
    if (sql.includes('RELEASE_LOCK')) return { rows: [{ released: 1 }] };
    return { rows: sql.startsWith('SELECT checksum') ? [{ checksum: 'wrong' }] : [] };
  });
  await assert.rejects(migrate(pool), { code: 'MIGRATION_CHECKSUM' });
  const lock = pool.calls.find(call => call.sql.includes('GET_LOCK')).params[0];
  assert.match(lock, /^operations:[a-f0-9]{48}$/);
  assert.deepEqual(pool.calls.at(-1).params, [lock]);
  assert.equal(pool.calls.some(call => call.sql.startsWith('INSERT INTO schema_migrations')), false);
  assert.equal(pool.releases, 1);
});
