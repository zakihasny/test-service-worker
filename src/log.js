// Intentionally do not log Error.message, URLs, request bodies or credentials.
export function log(event, fields = {}) { console.log(JSON.stringify({ time: new Date().toISOString(), event, ...fields })); }
export function safeCode(error) { return /^[A-Z0-9_]{2,40}$/.test(error?.code || '') ? error.code : 'INTERNAL_ERROR'; }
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
