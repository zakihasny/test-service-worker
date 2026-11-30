import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { config } from './config.js';
import { assertVersion, createPool, databaseError } from './db.js';
import { log, startupDiagnostic } from './log.js';

export async function migrate(pool, { directory = new URL('../migrations/', import.meta.url) } = {}) {
  const client = await pool.connect();
  let lock;
  try {
    const database = await assertVersion(client);
    const name = 'operations:' + createHash('sha256').update(database).digest('hex').slice(0, 48);
    const { rows: [status] } = await client.query('SELECT GET_LOCK(?, 15) AS acquired', [name]);
    if (Number(status.acquired) !== 1) throw databaseError('MIGRATION_LOCK', 'MySQL migration lock is busy');
    lock = name;

    await client.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      version VARCHAR(50) PRIMARY KEY, checksum CHAR(64) NOT NULL,
      applied_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin`);
    for (const file of (await readdir(directory)).filter(name => /^\d+_.+\.sql$/.test(name)).sort()) {
      const sql = (await readFile(new URL(file, directory), 'utf8')).replace(/\r\n/g, '\n');
      const hash = createHash('sha256').update(sql).digest('hex');
      const id = file.split('_')[0];
      const { rows } = await client.query('SELECT checksum FROM schema_migrations WHERE version = ?', [id]);
      if (rows.length) {
        if (rows[0].checksum !== hash) throw databaseError('MIGRATION_CHECKSUM', 'Applied migration checksum differs');
        continue;
      }

      // MySQL DDL commits independently. Each statement must be safe to rerun.
      const statements = sql.split(/^-- next-statement\s*$/m).map(statement => statement.trim()).filter(Boolean);
      for (const statement of statements) await client.query(statement);
      await client.query('INSERT INTO schema_migrations(version, checksum) VALUES(?, ?)', [id, hash]);
      log('migration_applied', { version: id });
    }
  } finally {
    if (lock) {
      try {
        const { rows: [status] } = await client.query('SELECT RELEASE_LOCK(?) AS released', [lock]);
        if (Number(status.released) !== 1) client.destroy();
      } catch { client.destroy(); }
    }
    client.release();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let pool;
  try {
    pool = createPool(config('migrate'));
    await migrate(pool);
  } catch (error) {
    log('migration_failed', startupDiagnostic(error));
    process.exitCode = 1;
  } finally { await pool?.end(); }
}
