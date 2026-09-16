export function integer(value, fallback, min, max, name) {
  const number = Number(value ?? fallback);
  if (!Number.isInteger(number) || number < min || number > max) throw new Error(`Invalid ${name}`);
  return number;
}
function required(env, name, length = 1) {
  const value = env[name]?.trim();
  if (!value || value.length < length || value.includes('REPLACE_WITH_')) throw new Error(`${name} is required (minimum ${length} characters; replace example placeholders)`);
  return value;
}
export function config(role, env = process.env) {
  if (!['web','worker','cron','migrate','queue-setup'].includes(role)) throw new Error('Invalid service role');
  const common = { role, logLevel: env.LOG_LEVEL || 'info' };
  if (role === 'cron') return { ...common, webUrl: required(env, 'WEB_BASE_URL'), cronSecret: required(env, 'CRON_SHARED_SECRET', 32) };
  const namespace = env.QUEUE_NAMESPACE || 'operations';
  if (!/^[a-z][a-z0-9_-]{0,30}$/.test(namespace)) throw new Error('Invalid QUEUE_NAMESPACE');
  const result = {
    ...common, databaseUrl: role === 'queue-setup' ? undefined : required(env, 'DATABASE_URL'), namespace,
    poolMax: integer(env.DB_POOL_MAX, 10, 1, 50, 'DB_POOL_MAX'),
    maxAttempts: integer(env.JOB_MAX_ATTEMPTS, 5, 1, 20, 'JOB_MAX_ATTEMPTS'),
    outboxIntervalMs: integer(env.OUTBOX_INTERVAL_MS, 1000, 100, 60000, 'OUTBOX_INTERVAL_MS'),
    natsUrl: role === 'migrate' ? undefined : required(env, 'NATS_URL'),
    concurrency: integer(env.WORKER_CONCURRENCY, 2, 1, 20, 'WORKER_CONCURRENCY')
  };
  if (role === 'web') Object.assign(result, {
    port: integer(env.PORT, 80, 1, 65535, 'PORT'), host: env.HOST || '0.0.0.0',
    apiToken: required(env, 'API_TOKEN', 32), cronSecret: required(env, 'CRON_SHARED_SECRET', 32)
  });
  if (role === 'web' && result.apiToken === result.cronSecret) throw new Error('API_TOKEN and CRON_SHARED_SECRET must differ');
  return result;
}
