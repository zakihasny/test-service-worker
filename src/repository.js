import { randomUUID } from 'node:crypto';
import { transaction } from './db.js';
import { AppError, fingerprint, validate } from './validation.js';

export const publicJob = row => row && ({ id: row.id, kind: row.kind, status: row.status, attempts: row.attempts, generation: row.generation, result: row.result, error: row.error_message, createdAt: row.created_at, completedAt: row.completed_at });
export async function enqueue(client, job, channel = 'commands') {
  await client.query(`INSERT INTO operations.outbox(job_id,channel,generation,payload)
    VALUES($1,$2,$3,$4::jsonb) ON CONFLICT(job_id,channel,generation) DO NOTHING`,
  [job.id, channel, job.generation, JSON.stringify({ jobId: job.id, generation: job.generation, ...(channel === 'dead' ? { kind: job.kind, errorCode: job.error_code } : {}) })]);
}
async function event(client, jobId, name, details = {}) {
  await client.query('INSERT INTO operations.job_events(job_id,event,details) VALUES($1,$2,$3::jsonb)', [jobId, name, JSON.stringify(details)]);
}
export function classify(error) {
  if (error instanceof AppError) return { permanent: true, code: error.code, message: error.message };
  if (error?.code === '23505') return { permanent: true, code: 'DUPLICATE_RECORD', message: 'Data dengan identitas tersebut sudah ada.' };
  if (error?.code === '23503') return { permanent: true, code: 'REFERENCE_NOT_FOUND', message: 'Site atau pegawai rujukan tidak ditemukan.' };
  if (error?.code === '23514' || error?.code === '22001') return { permanent: true, code: 'INVALID_DATA', message: 'Data tidak memenuhi aturan database.' };
  return { permanent: false, code: 'PROCESSING_ERROR', message: 'Pemrosesan belum berhasil. Periksa log operasional.' };
}
export class Repository {
  constructor(pool, { maxAttempts = 5 } = {}) { this.pool = pool; this.maxAttempts = maxAttempts; }
  async submit(kind, input, key) {
    const payload = validate(kind, input);
    const hash = fingerprint(kind, payload);
    return transaction(this.pool, async client => {
      const { rows } = await client.query(`INSERT INTO operations.jobs(id,kind,idempotency_key,fingerprint,payload)
        VALUES($1,$2,$3,$4,$5::jsonb) ON CONFLICT(idempotency_key) DO NOTHING RETURNING *`, [randomUUID(), kind, key, hash, JSON.stringify(payload)]);
      if (!rows.length) {
        const prior = (await client.query('SELECT * FROM operations.jobs WHERE idempotency_key=$1', [key])).rows[0];
        if (prior.fingerprint !== hash) throw new AppError(409, 'Idempotency-Key sudah digunakan untuk permintaan berbeda.', 'IDEMPOTENCY_CONFLICT');
        return { ...publicJob(prior), duplicate: true };
      }
      await enqueue(client, rows[0]);
      await event(client, rows[0].id, 'queued');
      return { ...publicJob(rows[0]), duplicate: false };
    });
  }
  async retry(id) {
    return transaction(this.pool, async client => {
      const job = (await client.query('SELECT * FROM operations.jobs WHERE id=$1 FOR UPDATE', [id])).rows[0];
      if (!job) throw new AppError(404, 'Job tidak ditemukan.');
      if (job.status !== 'failed') throw new AppError(409, 'Hanya job gagal yang dapat dicoba kembali.');
      const updated = (await client.query(`UPDATE operations.jobs SET status='queued',attempts=0,generation=generation+1,
        error_code=NULL,error_message=NULL,completed_at=NULL,result=NULL WHERE id=$1 RETURNING *`, [id])).rows[0];
      await enqueue(client, updated);
      await event(client, id, 'manual_retry', { generation: updated.generation });
      return publicJob(updated);
    });
  }
  async job(id) {
    const row = (await this.pool.query('SELECT * FROM operations.jobs WHERE id=$1', [id])).rows[0];
    if (!row) throw new AppError(404, 'Job tidak ditemukan.');
    const events = (await this.pool.query('SELECT event,details,created_at FROM operations.job_events WHERE job_id=$1 ORDER BY id DESC LIMIT 50', [id])).rows;
    return { ...publicJob(row), events };
  }
  async jobs() { return (await this.pool.query('SELECT * FROM operations.jobs ORDER BY created_at DESC LIMIT 100')).rows.map(publicJob); }
  async overview() {
    const counts = (await this.pool.query(`SELECT
      (SELECT count(*)::int FROM operations.sites) AS sites,
      (SELECT count(*)::int FROM operations.employees) AS employees,
      (SELECT count(*)::int FROM operations.devices) AS devices,
      (SELECT count(*)::int FROM operations.licenses) AS licenses,
      (SELECT count(*)::int FROM operations.jobs WHERE status='queued') AS queued,
      (SELECT count(*)::int FROM operations.jobs WHERE status='failed') AS failed,
      (SELECT count(*)::int FROM operations.outbox WHERE published_at IS NULL) AS pending_outbox`)).rows[0];
    const alerts = (await this.pool.query(`SELECT a.id,l.issuer,l.sku,l.expiry_date::text,a.as_of::text,a.days_remaining
      FROM operations.license_alerts a JOIN operations.licenses l ON l.id=a.license_id ORDER BY a.created_at DESC LIMIT 30`)).rows;
    const reports = (await this.pool.query('SELECT id,as_of::text,summary,created_at FROM operations.reports ORDER BY created_at DESC LIMIT 10')).rows;
    return { counts, alerts, reports };
  }
  async inventory(type) {
    const queries = {
      sites: 'SELECT id,name,city,created_at FROM operations.sites ORDER BY name LIMIT 200',
      employees: 'SELECT e.id,e.full_name,e.email,e.title,e.site_id,s.name AS site FROM operations.employees e JOIN operations.sites s ON s.id=e.site_id ORDER BY e.created_at DESC LIMIT 200',
      devices: 'SELECT d.id,d.asset_tag,d.name,d.site_id,d.employee_id,s.name AS site,e.full_name AS employee FROM operations.devices d JOIN operations.sites s ON s.id=d.site_id LEFT JOIN operations.employees e ON e.id=d.employee_id ORDER BY d.created_at DESC LIMIT 200',
      licenses: 'SELECT l.id,l.issuer,l.sku,l.expiry_date::text,l.site_id,s.name AS site FROM operations.licenses l LEFT JOIN operations.sites s ON s.id=l.site_id ORDER BY l.expiry_date LIMIT 200'
    };
    if (!queries[type]) throw new AppError(404, 'Jenis data tidak ditemukan.');
    return (await this.pool.query(queries[type])).rows;
  }
  async process({ jobId, generation }) {
    try {
      return await transaction(this.pool, async client => {
        const job = (await client.query('SELECT * FROM operations.jobs WHERE id=$1 FOR UPDATE', [jobId])).rows[0];
        if (!job) throw new AppError(404, 'Job tidak ditemukan.', 'JOB_NOT_FOUND');
        if (job.generation !== generation || job.status !== 'queued') return { status: 'ignored' };
        const payload = validate(job.kind, job.payload);
        const result = await handleBusiness(client, job, payload);
        await client.query("UPDATE operations.jobs SET status='completed',attempts=attempts+1,result=$2::jsonb,error_code=NULL,error_message=NULL,completed_at=now() WHERE id=$1", [jobId, JSON.stringify(result)]);
        await event(client, jobId, 'completed', { generation });
        return { status: 'completed', result };
      });
    } catch (error) {
      if (error?.code === 'JOB_NOT_FOUND') throw error;
      const failure = classify(error);
      return transaction(this.pool, async client => {
        const job = (await client.query('SELECT * FROM operations.jobs WHERE id=$1 FOR UPDATE', [jobId])).rows[0];
        if (!job || job.generation !== generation || job.status !== 'queued') return { status: 'ignored' };
        const attempts = job.attempts + 1;
        const terminal = failure.permanent || attempts >= this.maxAttempts;
        const updated = (await client.query(`UPDATE operations.jobs SET attempts=$2,status=$3,error_code=$4,error_message=$5,
          completed_at=CASE WHEN $3='failed' THEN now() ELSE NULL END WHERE id=$1 RETURNING *`, [jobId, attempts, terminal ? 'failed' : 'queued', failure.code, failure.message])).rows[0];
        await event(client, jobId, terminal ? 'failed' : 'retry', { code: failure.code, attempts, generation });
        if (terminal) await enqueue(client, updated, 'dead');
        return { status: terminal ? 'failed' : 'retry', delayMs: Math.min(60000, 1000 * 2 ** attempts) };
      });
    }
  }
}
export async function handleBusiness(client, job, p) {
  const id = randomUUID();
  switch (job.kind) {
    case 'site.create': await client.query('INSERT INTO operations.sites(id,name,city) VALUES($1,$2,$3)', [id,p.name,p.city]); return { id };
    case 'employee.create': await client.query('INSERT INTO operations.employees(id,full_name,email,title,site_id) VALUES($1,$2,$3,$4,$5)', [id,p.fullName,p.email,p.title,p.siteId]); return { id };
    case 'device.create': {
      if (p.employeeId) {
        const employee = (await client.query('SELECT site_id FROM operations.employees WHERE id=$1 FOR SHARE', [p.employeeId])).rows[0];
        if (!employee || employee.site_id !== p.siteId) throw new AppError(400, 'Pegawai dan device harus berada di site yang sama.', 'SITE_MISMATCH');
      }
      await client.query('INSERT INTO operations.devices(id,asset_tag,name,site_id,employee_id) VALUES($1,$2,$3,$4,$5)', [id,p.assetTag,p.name,p.siteId,p.employeeId]); return { id };
    }
    case 'license.create': await client.query('INSERT INTO operations.licenses(id,issuer,sku,expiry_date,site_id) VALUES($1,$2,$3,$4::date,$5)', [id,p.issuer,p.sku,p.expiryDate,p.siteId]); return { id };
    case 'license.scan': {
      const candidates = (await client.query('SELECT id,expiry_date-$1::date AS days_remaining FROM operations.licenses WHERE expiry_date <= $1::date+$2::int ORDER BY expiry_date', [p.asOf,p.thresholdDays])).rows;
      let added = 0;
      for (const license of candidates) {
        const inserted = await client.query(`INSERT INTO operations.license_alerts(id,license_id,as_of,threshold_days,days_remaining)
          VALUES($1,$2,$3::date,$4,$5) ON CONFLICT(license_id,as_of,threshold_days) DO NOTHING`, [randomUUID(),license.id,p.asOf,p.thresholdDays,license.days_remaining]);
        added += inserted.rowCount;
      }
      return { matched: candidates.length, alertsCreated: added, asOf: p.asOf };
    }
    case 'report.generate': {
      const summary = (await client.query(`SELECT
        (SELECT count(*)::int FROM operations.employees) AS employees,
        (SELECT count(*)::int FROM operations.devices) AS devices,
        (SELECT count(*)::int FROM operations.sites) AS sites,
        (SELECT count(*)::int FROM operations.licenses) AS licenses,
        (SELECT count(*)::int FROM operations.licenses WHERE expiry_date < $1::date) AS expired_licenses`, [p.asOf])).rows[0];
      await client.query('INSERT INTO operations.reports(id,job_id,as_of,summary) VALUES($1,$2,$3::date,$4::jsonb)', [id,job.id,p.asOf,JSON.stringify(summary)]);
      return { id, asOf: p.asOf, summary };
    }
    default: throw new AppError(400, 'Jenis job tidak didukung.', 'UNKNOWN_JOB');
  }
}
