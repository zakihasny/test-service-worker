// Intentionally do not log Error.message, URLs, request bodies or credentials.
export function log(event, fields = {}) { console.log(JSON.stringify({ time: new Date().toISOString(), event, ...fields })); }
export function safeCode(error) { return /^[A-Z0-9_]{2,40}$/.test(error?.code || '') ? error.code : 'INTERNAL_ERROR'; }
export function startupDiagnostic(error) {
  const code = safeCode(error);
  const hints = {
    CONFIG_INVALID: 'Check role-specific required variables, separate secrets, numeric ranges and true/false flags. See docs/NEO_APP.md.',
    ER_ACCESS_DENIED_ERROR: 'MySQL authentication failed. Check the credentials in DATABASE_URL.',
    ER_DBACCESS_DENIED_ERROR: 'MySQL denied access to the database in DATABASE_URL.',
    ER_BAD_DB_ERROR: 'Create the MySQL database selected by DATABASE_URL before migrating.',
    ER_TABLEACCESS_DENIED_ERROR: 'Check the MySQL account permissions. Migrations need DDL privileges.',
    DATABASE_TIMEOUT: 'Check MySQL connectivity, capacity, and transaction locks.',
    MIGRATION_LOCK: 'Wait for the active migration on this MySQL database before retrying.',
    SCHEMA_MISSING: 'Run migrations or explicitly enable RUN_MIGRATIONS_ON_START on the initializer.',
    DATABASE_VERSION: 'This application requires MySQL 8.0.16 or later in the 8.0 series.',
    MIGRATION_CHECKSUM: 'Applied migration checksum differs. Restore the original migration and add a new migration; do not rewrite history.',
    QUEUE_INCOMPATIBLE: 'Existing stream or consumer is incompatible. Review queue settings; startup will not overwrite it.',
    '10059': 'Command stream is missing. Run queue:setup or explicitly enable QUEUE_AUTO_SETUP on the initializer.',
    '10014': 'Durable consumer is missing. Run queue:setup or explicitly enable QUEUE_AUTO_SETUP on the initializer.',
    ECONNREFUSED: 'Dependency connection refused. Check resource status, internal host/port and resource bindings.',
    ENOTFOUND: 'Dependency hostname could not be resolved. Check same-project/environment resource bindings.',
    EACCES: 'Permission denied. Check runtime permissions and the configured listener port.'
  };
  return { code, hint: hints[code] || 'Check dependency status, resource bindings, namespace, quotas and permissions. Error details are omitted to protect credentials.' };
}
export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
export async function shutdownOnSignal(close) {
  let closing = false;
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, async () => {
    if (closing) return;
    closing = true;
    const deadline = setTimeout(() => process.exit(1), 30000);
    deadline.unref();
    try { await close(); clearTimeout(deadline); process.exit(0); }
    catch (error) { log('shutdown_failed', { code: safeCode(error) }); process.exit(1); }
  });
}
