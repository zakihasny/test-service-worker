import { createClient } from 'redis';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { log, safeCode } from './log.js';

const manifest = await readFile(new URL('../migrations/001_initial.json', import.meta.url), 'utf8');
const { keys: keyTypes, jobEventKey, version } = JSON.parse(manifest);
export const schemaVersion = version;
export const schemaChecksum = createHash('sha256').update(manifest.replace(/\r\n/g, '\n')).digest('hex');
const common = await readFile(new URL('./redis/common.lua', import.meta.url), 'utf8');
const scripts = Object.fromEntries(await Promise.all(['bootstrap', 'jobs', 'process', 'outbox'].map(async name =>
  [name, common + '\n' + await readFile(new URL('./redis/' + name + '.lua', import.meta.url), 'utf8')]
)));

export function databaseError(code, message) { return Object.assign(new Error(message), { code }); }

function redisError(error) {
  const code = /^(?:ERR )?(WRONGPASS|NOAUTH|NOPERM|WRONGTYPE|READONLY|OOM|STATE_CORRUPT)\b/.exec(error.message)?.[1];
  return code ? databaseError(code, 'Redis rejected an application operation') : error;
}

function deadline(work, ms) {
  let timer;
  const expired = new Promise((_, reject) => {
    timer = setTimeout(() => reject(databaseError('DATABASE_TIMEOUT', 'Redis operation timed out')), ms);
    timer.unref?.();
  });
  return Promise.race([work, expired]).finally(() => clearTimeout(timer));
}

export function createDatabase({ redisUrl, redisKeyPrefix }) {
  const url = new URL(redisUrl);
  const client = createClient({
    url: redisUrl, disableOfflineQueue: true, commandsQueueMaxLength: 1000,
    socket: {
      connectTimeout: 5000,
      reconnectStrategy: (attempt, error) => /^(WRONGPASS|NOAUTH|NOPERM)$/.test(redisError(error).code)
        ? error : Math.min(200 * (attempt + 1), 2000),
      ...(url.protocol === 'rediss:' ? { tls: true, rejectUnauthorized: true } : {})
    }
  });
  client.on('error', error => log('database_connection_error', { code: safeCode(error) }));
  const keys = Object.fromEntries(Object.keys(keyTypes).map(name => [name, redisKeyPrefix + ':' + name]));
  const eventKey = id => redisKeyPrefix + ':events:' + id;
  let opening;

  function close() { if (client.isOpen) client.destroy(); }

  async function command(work, ms = 25000) {
    try { return await deadline(work(client.withAbortSignal(AbortSignal.timeout(ms))), ms); }
    catch (error) { throw redisError(error); }
  }

  return {
    keys, eventKey, command, close,
    connect() {
      opening ??= deadline(client.connect(), 6000).catch(error => { close(); throw redisError(error); });
      return opening;
    },
    async run(name, input, jobId) {
      const scriptKeys = Object.values(keys);
      const namesAndTypes = Object.entries(keyTypes);
      if (jobId) {
        scriptKeys.push(eventKey(jobId));
        namesAndTypes.push(['events', jobEventKey]);
      }
      const result = await command(redis => redis.eval(scripts[name], {
        keys: scriptKeys, arguments: [JSON.stringify(namesAndTypes), JSON.stringify(input)]
      }), name === 'outbox' ? 5000 : undefined);
      return JSON.parse(result);
    }
  };
}

export async function verifyServer(db) {
  await db.connect();
  const [server, cluster] = await db.command(redis => Promise.all([redis.info('server'), redis.info('cluster')]));
  if (!/^redis_version:7\.2\.\d+(?:[-+][^\r\n]+)?\r?$/m.test(server) || !/^cluster_enabled:0\r?$/m.test(cluster)) {
    throw databaseError('DATABASE_VERSION', 'Standalone Redis 7.2 required');
  }
}
