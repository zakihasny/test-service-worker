import pg from 'pg';
import { log, safeCode } from './log.js';
export function createPool(options) {
  const pool = new pg.Pool({ connectionString: options.databaseUrl, max: options.poolMax, connectionTimeoutMillis: 5000, idleTimeoutMillis: 30000,
    statement_timeout: 20000, query_timeout: 25000, idle_in_transaction_session_timeout: 30000,
    application_name: `operations-${options.role}` });
  pool.on('error', error => log('database_pool_error', { code: safeCode(error) }));
  return pool;
}
export async function transaction(pool, work) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SET LOCAL statement_timeout = '20s'");
    await client.query("SET LOCAL lock_timeout = '5s'");
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
  finally { client.release(); }
}
export async function assertSchema(pool) {
  const { rows } = await pool.query("SELECT version FROM operations.schema_migrations WHERE version = '001'");
  if (!rows.length) throw Object.assign(new Error('Run migrations before starting services'), { code: 'SCHEMA_MISSING' });
}
