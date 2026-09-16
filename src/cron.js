import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { config } from './config.js';
import { cronKey } from './validation.js';
import { sleep, log, safeCode } from './log.js';
export async function trigger(options, kind, asOf = new Date().toISOString().slice(0,10), fetcher = fetch, pause = sleep) {
  cronKey(kind,asOf);
  const base = new URL(options.webUrl);
  if (!['http:','https:'].includes(base.protocol) || base.username || base.password || base.search || base.hash || base.pathname !== '/') throw new Error('WEB_BASE_URL must be an HTTP(S) origin without credentials');
  const target = new URL(`/api/cron/${kind}`,base);
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await fetcher(target,{ method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${options.cronSecret}` }, body: JSON.stringify({ asOf }), signal: AbortSignal.timeout(15000) });
      if (response.status === 202) return await response.json();
      if (response.status >= 400 && response.status < 500 && response.status !== 429) { const error = new Error('Cron request rejected'); error.code = 'CRON_REJECTED'; throw error; }
      throw new Error('Cron service temporarily unavailable');
    } catch (error) {
      if (error.code === 'CRON_REJECTED' || attempt === 2) throw error;
      await pause(1000 * 2 ** attempt);
    }
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { const job = await trigger(config('cron'),process.argv[2] || 'license.scan',process.argv[3]); log('cron_accepted',{ jobId: job.id, duplicate: job.duplicate }); }
  catch (error) { log('cron_failed',{ code: safeCode(error) }); process.exitCode = 1; }
}
