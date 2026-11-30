import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { config } from './config.js';
import { createDatabase, databaseError, schemaVersion as version, schemaChecksum as checksum, verifyServer } from './db.js';
import { log, startupDiagnostic } from './log.js';

function verifySchema(schema) {
  if (schema.version !== version) throw databaseError('SCHEMA_MISSING', 'Run Redis schema initialization before starting services');
  if (schema.checksum !== checksum) throw databaseError('MIGRATION_CHECKSUM', 'Redis schema checksum differs');
}

export async function assertSchema(db) {
  await verifyServer(db);
  verifySchema(await db.command(redis => redis.hGetAll(db.keys.schema)));
}

export async function migrate(db) {
  await verifyServer(db);
  const schema = await db.run('bootstrap', { version, checksum, now: new Date().toISOString() });
  verifySchema(schema);
  if (schema.applied) log('migration_applied', { version });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let db;
  try {
    db = createDatabase(config('migrate'));
    await migrate(db);
  } catch (error) {
    log('migration_failed', startupDiagnostic(error));
    process.exitCode = 1;
  } finally { db?.close(); }
}
