import mysql from 'mysql2/promise';
import { readFileSync } from 'node:fs';
import { parseDatabaseUrl } from './config.js';
import { log, safeCode } from './log.js';

export function databaseError(code, message, cause) {
  return Object.assign(new Error(message, { cause }), { code });
}

const unavailableCodes = new Set([
  'COMMIT_UNCERTAIN', 'DATABASE_TIMEOUT', 'DATABASE_UNAVAILABLE',
  'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'ENOTFOUND', 'PROTOCOL_CONNECTION_LOST',
  'ER_ACCESS_DENIED_ERROR', 'ER_DBACCESS_DENIED_ERROR', 'ER_BAD_DB_ERROR',
  'ER_TABLEACCESS_DENIED_ERROR', 'ER_NO_SUCH_TABLE', 'ER_SERVER_SHUTDOWN', 'ER_OPTION_PREVENTS_STATEMENT'
]);

export function isDatabaseUnavailable(error) {
  return error?.fatal === true || unavailableCodes.has(error?.code);
}

function bounded(work, ms, onTimeout) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(databaseError('DATABASE_TIMEOUT', 'MySQL operation timed out'));
      onTimeout();
    }, ms);
    timer.unref?.();
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

export function createPool(options) {
  const ssl = options.mysqlTls ? {
    rejectUnauthorized: true, verifyIdentity: true,
    ...(options.mysqlCaFile ? { ca: readFileSync(options.mysqlCaFile, 'utf8') } : {})
  } : undefined;
  const native = mysql.createPool({
    ...parseDatabaseUrl(options.databaseUrl), ...(ssl ? { ssl } : {}),
    connectionLimit: options.poolMax, queueLimit: options.poolMax * 4, connectTimeout: 5000,
    charset: 'UTF8MB4_BIN', timezone: 'Z', dateStrings: ['DATE'], supportBigNumbers: true,
    bigNumberStrings: true, multipleStatements: false
  });
  native.on('error', error => log('database_pool_error', { code: safeCode(error) }));

  async function connect() {
    let expired = false;
    const request = native.getConnection().then(connection => {
      if (expired) connection.release();
      return connection;
    });
    let connection;
    try { connection = await bounded(request, 5000, () => { expired = true; }); }
    catch (error) { throw error.code ? error : databaseError('DATABASE_UNAVAILABLE', 'MySQL connection unavailable', error); }

    let destroyed = false;
    const client = {
      async query(sql, values = []) {
        try {
          const operation = values.length ? connection.execute(sql, values) : connection.query(sql);
          const [data] = await bounded(operation, 25000, () => client.destroy());
          return Array.isArray(data) ? { rows: data } : { rows: [], rowCount: data.affectedRows };
        } catch (error) {
          if (error.fatal) client.destroy();
          throw error;
        }
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        connection.destroy();
      },
      release() { if (!destroyed) connection.release(); }
    };
    try {
      await client.query("SET SESSION time_zone = '+00:00', SESSION innodb_lock_wait_timeout = 5");
      return client;
    } catch (error) { client.destroy(); throw error; }
  }

  return {
    connect,
    async query(sql, values) {
      const client = await connect();
      try { return await client.query(sql, values); }
      finally { client.release(); }
    },
    end: () => native.end()
  };
}

export async function transaction(pool, work) {
  const client = await pool.connect();
  try {
    await client.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
    await client.query('START TRANSACTION');
    let result;
    try { result = await work(client); }
    catch (error) {
      await client.query('ROLLBACK').catch(() => client.destroy());
      throw error;
    }
    try { await client.query('COMMIT'); }
    catch (error) {
      client.destroy();
      throw databaseError('COMMIT_UNCERTAIN', 'MySQL commit could not be confirmed', error);
    }
    return result;
  } finally { client.release(); }
}

export async function assertVersion(client) {
  const { rows: [server] } = await client.query('SELECT VERSION() AS version, DATABASE() AS database_name');
  const patch = /^8\.0\.(\d+)(?:[-+].*)?$/.exec(server?.version)?.[1];
  if (!patch || Number(patch) < 16 || /mariadb/i.test(server.version)) {
    throw databaseError('DATABASE_VERSION', 'MySQL 8.0.16 or later in the 8.0 series is required');
  }
  return server.database_name;
}

export async function assertSchema(pool) {
  await assertVersion(pool);
  try {
    const { rows } = await pool.query("SELECT version FROM schema_migrations WHERE version = '001'");
    if (rows.length) return;
  } catch (error) { if (error.code !== 'ER_NO_SUCH_TABLE') throw error; }
  throw databaseError('SCHEMA_MISSING', 'Run migrations before starting services');
}
