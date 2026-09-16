import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { config } from './config.js';
import { createPool } from './db.js';
import { log, startupDiagnostic } from './log.js';
export async function migrate(pool) {
  const client = await pool.connect();
  try {
    const version = await client.query("SELECT current_setting('server_version_num')::int AS version");
    if (Math.floor(version.rows[0].version / 10000) !== 16) throw Object.assign(new Error('PostgreSQL 16 required'), { code: 'DATABASE_VERSION' });
    await client.query("SELECT pg_advisory_lock(hashtext('employee-asset-operations:migrations'))");
    await client.query('CREATE SCHEMA IF NOT EXISTS operations');
    await client.query('CREATE TABLE IF NOT EXISTS operations.schema_migrations (version text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())');
    const directory = new URL('../migrations/', import.meta.url);
    for (const file of (await readdir(directory)).filter(name => /^\d+_.+\.sql$/.test(name)).sort()) {
      const sql = await readFile(new URL(file, directory), 'utf8');
      const hash = createHash('sha256').update(sql.replace(/\r\n/g, '\n')).digest('hex');
      const id = file.split('_')[0];
      const existing = await client.query('SELECT checksum FROM operations.schema_migrations WHERE version=$1', [id]);
      if (existing.rows.length) {
        if (existing.rows[0].checksum !== hash) throw Object.assign(new Error(`Migration checksum changed: ${id}`), { code: 'MIGRATION_CHECKSUM' });
        continue;
      }
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query('INSERT INTO operations.schema_migrations(version,checksum) VALUES($1,$2)', [id, hash]);
        await client.query('COMMIT');
      } catch (error) { await client.query('ROLLBACK'); throw error; }
      log('migration_applied', { version: id });
    }
  } finally {
    await client.query("SELECT pg_advisory_unlock(hashtext('employee-asset-operations:migrations'))").catch(() => {});
    client.release();
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const pool = createPool(config('migrate'));
  try { await migrate(pool); } catch (error) { log('migration_failed', startupDiagnostic(error)); process.exitCode = 1; }
  finally { await pool.end(); }
}
