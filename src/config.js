function invalid(message) { return Object.assign(new Error(message), { code: 'CONFIG_INVALID' }); }
export function integer(value, fallback, min, max, name) {
  const number = Number(value ?? fallback);
  if (!Number.isInteger(number) || number < min || number > max) throw invalid(`Invalid ${name}`);
  return number;
}
export function boolean(value, name) {
  if (value === undefined) return false;
  if (value === 'true') return true;
  if (value === 'false') return false;
  throw invalid(`Invalid ${name}: use true or false`);
}
export function appRole(env = process.env) {
  const role = env.APP_ROLE ?? 'web';
  if (!['web','worker'].includes(role)) throw invalid('Invalid APP_ROLE: use web or worker');
  return role;
}
function required(env, name, length = 1) {
  const value = env[name]?.trim();
  if (!value || value.length < length || value.includes('REPLACE_WITH_')) throw invalid(`${name} is required (minimum ${length} characters; replace example placeholders)`);
  return value;
}
export function parseDatabaseUrl(value) {
  let url, user, password, database;
  try {
    url = new URL(value);
    user = decodeURIComponent(url.username);
    password = decodeURIComponent(url.password);
    database = decodeURIComponent(url.pathname.slice(1));
  } catch { throw invalid('Invalid DATABASE_URL'); }
  if (url.protocol !== 'mysql:' || !url.hostname || !user || url.search || url.hash || !/^[A-Za-z0-9_$-]{1,64}$/.test(database)) {
    throw invalid('DATABASE_URL must use mysql:// and select a database');
  }
  return { host: url.hostname.replace(/^\[|\]$/g, ''), port: Number(url.port || 3306), user, password, database };
}
export function config(role, env = process.env) {
  if (!['web','worker','cron','migrate','queue-setup'].includes(role)) throw invalid('Invalid service role');
  const common = { role, logLevel: env.LOG_LEVEL || 'info' };
  if (role === 'cron') return { ...common, webUrl: required(env, 'WEB_BASE_URL'), cronSecret: required(env, 'CRON_SHARED_SECRET', 32) };
  const namespace = env.QUEUE_NAMESPACE || 'operations_mysql';
  if (!/^[a-z][a-z0-9_-]{0,30}$/.test(namespace)) throw invalid('Invalid QUEUE_NAMESPACE');
  const result = {
    ...common, databaseUrl: role === 'queue-setup' ? undefined : required(env, 'DATABASE_URL'), namespace,
    poolMax: integer(env.DB_POOL_MAX, 10, 1, 50, 'DB_POOL_MAX'),
    maxAttempts: integer(env.JOB_MAX_ATTEMPTS, 5, 1, 20, 'JOB_MAX_ATTEMPTS'),
    outboxIntervalMs: integer(env.OUTBOX_INTERVAL_MS, 1000, 100, 60000, 'OUTBOX_INTERVAL_MS'),
    natsUrl: role === 'migrate' ? undefined : required(env, 'NATS_URL'),
    concurrency: integer(env.WORKER_CONCURRENCY, 2, 1, 20, 'WORKER_CONCURRENCY')
  };
  if (result.databaseUrl) {
    parseDatabaseUrl(result.databaseUrl);
    result.mysqlTls = boolean(env.MYSQL_TLS, 'MYSQL_TLS');
    result.mysqlCaFile = env.MYSQL_CA_FILE?.trim() || undefined;
    if (result.mysqlCaFile && !result.mysqlTls) throw invalid('MYSQL_CA_FILE requires MYSQL_TLS=true');
  }
  if (['web','worker'].includes(role)) Object.assign(result, {
    runMigrationsOnStart: boolean(env.RUN_MIGRATIONS_ON_START, 'RUN_MIGRATIONS_ON_START'),
    queueAutoSetup: boolean(env.QUEUE_AUTO_SETUP, 'QUEUE_AUTO_SETUP')
  });
  if (role === 'web') Object.assign(result, {
    port: integer(env.PORT, 80, 1, 65535, 'PORT'), host: env.HOST || '0.0.0.0',
    apiToken: required(env, 'API_TOKEN', 32), cronSecret: required(env, 'CRON_SHARED_SECRET', 32)
  });
  if (role === 'web' && result.apiToken === result.cronSecret) throw invalid('API_TOKEN and CRON_SHARED_SECRET must differ');
  return result;
}
