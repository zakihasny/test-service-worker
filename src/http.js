import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { AppError, cronKey, idempotencyKey, uuid, validate } from './validation.js';
import { log, safeCode } from './log.js';
const digest = value => createHash('sha256').update(String(value)).digest();
export function authorized(header, expected) {
  if (!expected || typeof header !== 'string' || !header.startsWith('Bearer ')) return false;
  return timingSafeEqual(digest(header.slice(7)), digest(expected));
}
async function body(request, { allowEmpty = false } = {}) {
  const json = /^application\/json(?:;|$)/i.test(request.headers['content-type'] || '');
  if (!allowEmpty && !json) throw new AppError(415, 'Gunakan application/json.');
  if (Number(request.headers['content-length']) > 32768) throw new AppError(413, 'Permintaan terlalu besar.');
  const chunks = []; let size = 0;
  for await (const chunk of request) { size += chunk.length; if (size > 32768) throw new AppError(413, 'Permintaan terlalu besar.'); chunks.push(chunk); }
  if (allowEmpty && size === 0) return {};
  if (!json) throw new AppError(415, 'Gunakan application/json.');
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new AppError(400, 'JSON tidak valid.'); }
}
function send(response, status, data, head = false) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  response.end(head ? undefined : JSON.stringify(data));
}
export function createApp({ repository, options, health = async () => ({ database: true, queue: true }), publicRoot = new URL('../public/', import.meta.url) }) {
  const failures = new Map();
  const assets = { '/': ['index.html','text/html'], '/index.html': ['index.html','text/html'], '/app.js': ['app.js','text/javascript'], '/styles.css': ['styles.css','text/css'] };
  const server = http.createServer(async (request,response) => {
    const requestId = randomUUID();
    response.setHeader('X-Request-ID',requestId);
    response.setHeader('X-Content-Type-Options','nosniff');
    response.setHeader('Referrer-Policy','no-referrer');
    response.setHeader('X-Frame-Options','DENY');
    response.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    try {
      const pathname = (request.url || '/').split('?')[0];
      const head = request.method === 'HEAD';
      if ((request.method === 'GET' || head) && pathname === '/healthz') return send(response,200,{ status: 'ok' },head);
      if ((request.method === 'GET' || head) && pathname === '/health/ready') {
        const status = await health();
        return send(response,status.database && status.queue ? 200 : 503,status,head);
      }
      if ((request.method === 'GET' || head) && Object.hasOwn(assets,pathname)) {
        const [name,type] = assets[pathname];
        const content = await readFile(new URL(name,publicRoot));
        response.writeHead(200,{ 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-cache', 'Content-Length': content.length });
        return response.end(head ? undefined : content);
      }
      if (!pathname.startsWith('/api/')) throw new AppError(404,'Halaman tidak ditemukan.');
      if (!['GET','POST'].includes(request.method)) { response.setHeader('Allow','GET, POST'); throw new AppError(405,'Metode tidak didukung.'); }
      const cron = pathname.startsWith('/api/cron/');
      const address = request.socket.remoteAddress || 'unknown';
      const now = Date.now();
      for (const [key,value] of failures) if (now - value.since > 60000) failures.delete(key);
      if ((failures.get(address)?.count || 0) >= 30) throw new AppError(429,'Terlalu banyak percobaan akses. Tunggu satu menit.');
      if (!authorized(request.headers.authorization,cron ? options.cronSecret : options.apiToken)) {
        if (failures.size < 1000 || failures.has(address)) { const prior = failures.get(address) || { since: now,count: 0 }; prior.count++; failures.set(address,prior); }
        throw new AppError(401,'Kunci akses tidak valid.');
      }
      if (request.method === 'POST' && request.headers.origin) {
        let origin;
        try { origin = new URL(request.headers.origin); } catch { throw new AppError(403,'Origin tidak diizinkan.'); }
        if (origin.host !== request.headers.host || !['https:','http:'].includes(origin.protocol)) throw new AppError(403,'Origin tidak diizinkan.');
      }
      if (cron) {
        if (request.method !== 'POST') throw new AppError(405,'Cron harus menggunakan POST.');
        const kind = pathname.slice('/api/cron/'.length);
        const input = await body(request, { allowEmpty: true });
        if (!input || typeof input !== 'object' || Array.isArray(input)) throw new AppError(400,'Body Cron harus berupa objek JSON.');
        const asOf = input?.asOf ?? new Date().toISOString().slice(0,10);
        const key = cronKey(kind,asOf);
        const payload = validate(kind,kind === 'license.scan' ? { asOf, thresholdDays: 30 } : { asOf });
        return send(response,202,await repository.submit(kind,payload,key));
      }
      if (request.method === 'GET' && pathname === '/api/overview') return send(response,200,await repository.overview());
      if (request.method === 'GET' && pathname === '/api/jobs') return send(response,200,{ items: await repository.jobs() });
      const inventory = /^\/api\/inventory\/(sites|employees|devices|licenses)$/.exec(pathname);
      if (request.method === 'GET' && inventory) return send(response,200,{ items: await repository.inventory(inventory[1]) });
      const jobRoute = /^\/api\/jobs\/([^/]+)(\/retry)?$/.exec(pathname);
      if (jobRoute && uuid(jobRoute[1])) {
        if (request.method === 'GET' && !jobRoute[2]) return send(response,200,await repository.job(jobRoute[1]));
        if (request.method === 'POST' && jobRoute[2]) return send(response,202,await repository.retry(jobRoute[1]));
      }
      if (request.method === 'POST' && pathname === '/api/jobs') {
        const input = await body(request);
        const key = idempotencyKey(request.headers['idempotency-key']);
        const payload = validate(input?.kind,input?.payload);
        return send(response,202,await repository.submit(input.kind,payload,key));
      }
      throw new AppError(404,'Endpoint tidak ditemukan.');
    } catch (error) {
      const known = error instanceof AppError;
      if (!known) log('http_error',{ requestId, code: safeCode(error) });
      if (!response.headersSent) send(response,known ? error.status : 503,{ error: known ? error.message : 'Layanan belum tersedia. Coba kembali.', requestId });
      else response.end();
    }
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  server.keepAliveTimeout = 5000;
  return server;
}
