import { randomUUID } from 'node:crypto';
import { databaseError, isDatabaseUnavailable, transaction } from './db.js';
import { AppError, fingerprint, validate } from './validation.js';

const dayMs = 86400000;
const lastDate = Date.parse('9999-12-31');
const duplicate = 'ER_DUP_ENTRY';

export const publicJob = row => row && ({ id: row.id, kind: row.kind, status: row.status, attempts: row.attempts, generation: row.generation, result: row.result, error: row.error_message, createdAt: row.created_at, completedAt: row.completed_at });

export async function enqueue(client, job, channel = 'commands') {
  await client.query(`INSERT INTO outbox(job_id, channel, generation, payload)
    VALUES(?, ?, ?, ?) ON DUPLICATE KEY UPDATE id = id`,
  [job.id, channel, job.generation, JSON.stringify({ jobId: job.id, generation: job.generation, ...(channel === 'dead' ? { kind: job.kind, errorCode: job.error_code } : {}) })]);
}

async function event(client, jobId, name, details = {}) {
  await client.query('INSERT INTO job_events(job_id, `event`, details) VALUES(?, ?, ?)', [jobId, name, JSON.stringify(details)]);
}

export function classify(error) {
  if (error instanceof AppError) return { permanent: true, code: error.code, message: error.message };
  if (error?.code === duplicate) return { permanent: true, code: 'DUPLICATE_RECORD', message: 'Data dengan identitas tersebut sudah ada.' };
  if (error?.code === 'ER_NO_REFERENCED_ROW_2') return { permanent: true, code: 'REFERENCE_NOT_FOUND', message: 'Site atau pegawai rujukan tidak ditemukan.' };
  if (['ER_CHECK_CONSTRAINT_VIOLATED', 'ER_DATA_TOO_LONG'].includes(error?.code)) {
    return { permanent: true, code: 'INVALID_DATA', message: 'Data tidak memenuhi aturan database.' };
  }
  return { permanent: false, code: 'PROCESSING_ERROR', message: 'Pemrosesan belum berhasil. Periksa log operasional.' };
}

function counts(row) {
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [key, Number(value)]));
}

export class Repository {
  constructor(pool, { maxAttempts = 5 } = {}) { this.pool = pool; this.maxAttempts = maxAttempts; }

  async submit(kind, input, key) {
    const payload = validate(kind, input);
    const hash = fingerprint(kind, payload);
    const id = randomUUID();
    return transaction(this.pool, async client => {
      await client.query(`INSERT INTO jobs(id, kind, idempotency_key, fingerprint, payload)
        VALUES(?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE id = id`, [id, kind, key, hash, JSON.stringify(payload)]);
      const { rows: [job] } = await client.query('SELECT * FROM jobs WHERE idempotency_key = ? FOR UPDATE', [key]);
      if (!job) throw databaseError('JOB_STATE', 'Idempotency record could not be read');
      if (job.fingerprint !== hash) throw new AppError(409, 'Idempotency-Key sudah digunakan untuk permintaan berbeda.', 'IDEMPOTENCY_CONFLICT');
      if (job.id !== id) return { ...publicJob(job), duplicate: true };
      await enqueue(client, job);
      await event(client, id, 'queued');
      return { ...publicJob(job), duplicate: false };
    });
  }

  async retry(id) {
    id = id.toLowerCase();
    return transaction(this.pool, async client => {
      const { rows: [job] } = await client.query('SELECT * FROM jobs WHERE id = ? FOR UPDATE', [id]);
      if (!job) throw new AppError(404, 'Job tidak ditemukan.');
      if (job.status !== 'failed') throw new AppError(409, 'Hanya job gagal yang dapat dicoba kembali.');
      await client.query(`UPDATE jobs SET status = 'queued', attempts = 0, generation = generation + 1,
        error_code = NULL, error_message = NULL, completed_at = NULL, result = NULL WHERE id = ?`, [id]);
      const updated = { ...job, status: 'queued', attempts: 0, generation: job.generation + 1,
        error_code: null, error_message: null, completed_at: null, result: null };
      await enqueue(client, updated);
      await event(client, id, 'manual_retry', { generation: updated.generation });
      return publicJob(updated);
    });
  }

  async job(id) {
    id = id.toLowerCase();
    const { rows: [row] } = await this.pool.query('SELECT * FROM jobs WHERE id = ?', [id]);
    if (!row) throw new AppError(404, 'Job tidak ditemukan.');
    const { rows: events } = await this.pool.query('SELECT `event`, details, created_at FROM job_events WHERE job_id = ? ORDER BY id DESC LIMIT 50', [id]);
    return { ...publicJob(row), events };
  }

  async jobs() { return (await this.pool.query('SELECT * FROM jobs ORDER BY created_at DESC LIMIT 100')).rows.map(publicJob); }

  async overview() {
    const { rows: [totals] } = await this.pool.query(`SELECT
      (SELECT COUNT(*) FROM sites) AS sites,
      (SELECT COUNT(*) FROM employees) AS employees,
      (SELECT COUNT(*) FROM devices) AS devices,
      (SELECT COUNT(*) FROM licenses) AS licenses,
      (SELECT COUNT(*) FROM jobs WHERE status = 'queued') AS queued,
      (SELECT COUNT(*) FROM jobs WHERE status = 'failed') AS failed,
      (SELECT COUNT(*) FROM outbox WHERE published_at IS NULL) AS pending_outbox`);
    const { rows: alerts } = await this.pool.query(`SELECT a.id, l.issuer, l.sku, l.expiry_date, a.as_of, a.days_remaining
      FROM license_alerts a JOIN licenses l ON l.id = a.license_id ORDER BY a.created_at DESC LIMIT 30`);
    const { rows: reports } = await this.pool.query('SELECT id, as_of, summary, created_at FROM reports ORDER BY created_at DESC LIMIT 10');
    return { counts: counts(totals), alerts, reports };
  }

  async inventory(type) {
    const queries = {
      sites: 'SELECT id, name, city, created_at FROM sites ORDER BY name LIMIT 200',
      employees: 'SELECT e.id, e.full_name, e.email, e.title, e.site_id, s.name AS site FROM employees e JOIN sites s ON s.id = e.site_id ORDER BY e.created_at DESC LIMIT 200',
      devices: 'SELECT d.id, d.asset_tag, d.name, d.site_id, d.employee_id, s.name AS site, e.full_name AS employee FROM devices d JOIN sites s ON s.id = d.site_id LEFT JOIN employees e ON e.id = d.employee_id ORDER BY d.created_at DESC LIMIT 200',
      licenses: 'SELECT l.id, l.issuer, l.sku, l.expiry_date, l.site_id, s.name AS site FROM licenses l LEFT JOIN sites s ON s.id = l.site_id ORDER BY l.expiry_date LIMIT 200'
    };
    if (!Object.hasOwn(queries, type)) throw new AppError(404, 'Jenis data tidak ditemukan.');
    return (await this.pool.query(queries[type])).rows;
  }

  async process({ jobId, generation }) {
    jobId = jobId.toLowerCase();
    try {
      return await transaction(this.pool, async client => {
        const { rows: [job] } = await client.query('SELECT * FROM jobs WHERE id = ? FOR UPDATE', [jobId]);
        if (!job) throw new AppError(404, 'Job tidak ditemukan.', 'JOB_NOT_FOUND');
        if (job.generation !== generation || job.status !== 'queued') return { status: 'ignored' };
        const payload = validate(job.kind, job.payload);
        const result = await handleBusiness(client, job, payload);
        await client.query(`UPDATE jobs SET status = 'completed', attempts = attempts + 1, result = ?,
          error_code = NULL, error_message = NULL, completed_at = CURRENT_TIMESTAMP(3) WHERE id = ?`, [JSON.stringify(result), jobId]);
        await event(client, jobId, 'completed', { generation });
        return { status: 'completed', result };
      });
    } catch (error) {
      if (error?.code === 'JOB_NOT_FOUND' || isDatabaseUnavailable(error)) throw error;
      const failure = classify(error);
      return transaction(this.pool, async client => {
        const { rows: [job] } = await client.query('SELECT * FROM jobs WHERE id = ? FOR UPDATE', [jobId]);
        if (!job || job.generation !== generation || job.status !== 'queued') return { status: 'ignored' };
        const attempts = job.attempts + 1;
        const terminal = failure.permanent || attempts >= this.maxAttempts;
        const status = terminal ? 'failed' : 'queued';
        await client.query(`UPDATE jobs SET attempts = ?, status = ?, error_code = ?, error_message = ?,
          completed_at = IF(?, CURRENT_TIMESTAMP(3), NULL) WHERE id = ?`,
        [attempts, status, failure.code, failure.message, terminal, jobId]);
        await event(client, jobId, terminal ? 'failed' : 'retry', { code: failure.code, attempts, generation });
        if (terminal) await enqueue(client, { ...job, error_code: failure.code }, 'dead');
        return { status: terminal ? 'failed' : 'retry', delayMs: Math.min(60000, 1000 * 2 ** attempts) };
      });
    }
  }
}

export async function handleBusiness(client, job, p) {
  const id = randomUUID();
  switch (job.kind) {
    case 'site.create':
      await client.query('INSERT INTO sites(id, name, city) VALUES(?, ?, ?)', [id, p.name, p.city]);
      return { id };
    case 'employee.create':
      await client.query('INSERT INTO employees(id, full_name, email, title, site_id) VALUES(?, ?, ?, ?, ?)', [id, p.fullName, p.email, p.title, p.siteId]);
      return { id };
    case 'device.create': {
      if (p.employeeId) {
        const { rows: [employee] } = await client.query('SELECT site_id FROM employees WHERE id = ? FOR SHARE', [p.employeeId]);
        if (!employee || employee.site_id !== p.siteId) throw new AppError(400, 'Pegawai dan device harus berada di site yang sama.', 'SITE_MISMATCH');
      }
      await client.query('INSERT INTO devices(id, asset_tag, name, site_id, employee_id) VALUES(?, ?, ?, ?, ?)', [id, p.assetTag, p.name, p.siteId, p.employeeId]);
      return { id };
    }
    case 'license.create':
      await client.query('INSERT INTO licenses(id, issuer, sku, expiry_date, site_id) VALUES(?, ?, ?, ?, ?)', [id, p.issuer, p.sku, p.expiryDate, p.siteId]);
      return { id };
    case 'license.scan': {
      const cutoff = new Date(Math.min(lastDate, Date.parse(p.asOf) + p.thresholdDays * dayMs)).toISOString().slice(0, 10);
      const { rows: candidates } = await client.query(`SELECT id, DATEDIFF(expiry_date, CAST(? AS DATE)) AS days_remaining
        FROM licenses WHERE expiry_date <= ? ORDER BY expiry_date, id`, [p.asOf, cutoff]);
      let added = 0;
      for (const license of candidates) {
        const alertId = randomUUID();
        const key = [license.id, p.asOf, p.thresholdDays];
        await client.query(`INSERT INTO license_alerts(id, license_id, as_of, threshold_days, days_remaining)
          VALUES(?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE id = id`, [alertId, ...key, Number(license.days_remaining)]);
        const { rows: [alert] } = await client.query('SELECT id FROM license_alerts WHERE license_id = ? AND as_of = ? AND threshold_days = ?', key);
        if (!alert) throw databaseError('ALERT_STATE', 'License alert could not be read');
        if (alert.id === alertId) added++;
      }
      return { matched: candidates.length, alertsCreated: added, asOf: p.asOf };
    }
    case 'report.generate': {
      const { rows: [totals] } = await client.query(`SELECT
        (SELECT COUNT(*) FROM employees) AS employees,
        (SELECT COUNT(*) FROM devices) AS devices,
        (SELECT COUNT(*) FROM sites) AS sites,
        (SELECT COUNT(*) FROM licenses) AS licenses,
        (SELECT COUNT(*) FROM licenses WHERE expiry_date < ?) AS expired_licenses`, [p.asOf]);
      const summary = counts(totals);
      await client.query('INSERT INTO reports(id, job_id, as_of, summary) VALUES(?, ?, ?, ?)', [id, job.id, p.asOf, JSON.stringify(summary)]);
      return { id, asOf: p.asOf, summary };
    }
    default: throw new AppError(400, 'Jenis job tidak didukung.', 'UNKNOWN_JOB');
  }
}
