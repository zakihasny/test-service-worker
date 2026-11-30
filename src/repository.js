import { randomUUID } from 'node:crypto';
import { databaseError } from './db.js';
import { AppError, fingerprint, validate } from './validation.js';

const dayMs = 86400000;
const lastDate = Date.parse('9999-12-31');
const messages = {
  IDEMPOTENCY_CONFLICT: [409, 'Idempotency-Key sudah digunakan untuk permintaan berbeda.'],
  JOB_NOT_FOUND: [404, 'Job tidak ditemukan.'],
  NOT_FAILED: [409, 'Hanya job gagal yang dapat dicoba kembali.']
};
const inventoryIndexes = {
  sites: ['siteOrder', false], employees: ['employeeOrder', true],
  devices: ['deviceOrder', true], licenses: ['licenseExpiry', false]
};

export const publicJob = row => ({
  id: row.id, kind: row.kind, status: row.status, attempts: row.attempts, generation: row.generation,
  result: row.result, error: row.error_message, createdAt: row.created_at, completedAt: row.completed_at
});

function checked(result) {
  if (result.error) throw new AppError(...messages[result.error], result.error);
  return result;
}

function record(value) {
  if (value === null) throw databaseError('STATE_CORRUPT', 'Redis index points to a missing record');
  return JSON.parse(value);
}

export class Repository {
  constructor(db, { maxAttempts = 5 } = {}) { this.db = db; this.maxAttempts = maxAttempts; }

  async submit(kind, input, key) {
    const payload = validate(kind, input);
    const id = randomUUID();
    const result = checked(await this.db.run('jobs', {
      action: 'submit', id, kind, key, hash: fingerprint(kind, payload), payload, now: new Date().toISOString()
    }, id));
    return { ...publicJob(result.job), duplicate: result.duplicate };
  }

  async retry(id) {
    id = id.toLowerCase();
    const result = checked(await this.db.run('jobs', { action: 'retry', id, now: new Date().toISOString() }, id));
    return publicJob(result.job);
  }

  async job(id) {
    id = id.toLowerCase();
    const [value, events] = await this.db.command(redis => redis.multi()
      .hGet(this.db.keys.jobs, id)
      .lRange(this.db.eventKey(id), 0, 49)
      .exec());
    if (value === null) throw new AppError(404, 'Job tidak ditemukan.', 'JOB_NOT_FOUND');
    return { ...publicJob(record(value)), events: events.map(record) };
  }

  async records(type, ids) {
    if (ids.length === 0) return [];
    const rows = await this.db.command(redis => redis.hmGet(this.db.keys[type], ids));
    return rows.map(record);
  }

  async ordered(index, max, reverse = true) {
    return this.db.command(redis => redis.zRange(this.db.keys[index], 0, max - 1, { REV: reverse }));
  }

  async jobs() {
    return (await this.records('jobs', await this.ordered('jobOrder', 100))).map(publicJob);
  }

  async overview() {
    const { keys } = this.db;
    const [values, alertIds, reportIds] = await Promise.all([
      this.db.command(redis => redis.multi()
        .hLen(keys.sites).hLen(keys.employees).hLen(keys.devices).hLen(keys.licenses)
        .sCard(keys.queued).sCard(keys.failed).zCard(keys.pending).exec()),
      this.ordered('alertOrder', 30), this.ordered('reportOrder', 10)
    ]);
    const counts = Object.fromEntries(['sites', 'employees', 'devices', 'licenses', 'queued', 'failed', 'pending_outbox']
      .map((name, index) => [name, values[index]]));
    const [alertRows, reports] = await Promise.all([this.records('alerts', alertIds), this.records('reports', reportIds)]);
    const licenses = await this.records('licenses', alertRows.map(row => row.license_id));
    const alerts = alertRows.map(({ id, as_of, days_remaining }, index) => {
      const { issuer, sku, expiry_date } = licenses[index];
      return { id, issuer, sku, expiry_date, as_of, days_remaining };
    });
    return { counts, alerts, reports };
  }

  async inventory(type) {
    if (!Object.hasOwn(inventoryIndexes, type)) throw new AppError(404, 'Jenis data tidak ditemukan.');
    const [index, reverse] = inventoryIndexes[type];
    const entries = await this.ordered(index, 200, reverse);
    const ids = type === 'sites' || type === 'licenses' ? entries.map(entry => entry.slice(-36)) : entries;
    const rows = await this.records(type, ids);
    if (type === 'sites') return rows;

    const refs = [...new Set(rows.map(row => row.site_id).filter(Boolean))];
    const employees = type === 'devices' ? [...new Set(rows.map(row => row.employee_id).filter(Boolean))] : [];
    const [siteRows, employeeRows] = await Promise.all([this.records('sites', refs), this.records('employees', employees)]);
    const sitesById = new Map(siteRows.map(site => [site.id, site.name]));
    const employeesById = new Map(employeeRows.map(employee => [employee.id, employee.full_name]));
    return rows.map(row => ({
      ...row, site: sitesById.get(row.site_id) ?? null,
      ...(type === 'devices' ? { employee: employeesById.get(row.employee_id) ?? null } : {})
    }));
  }

  async scanCandidates({ asOf, thresholdDays }) {
    const { licenseExpiry } = this.db.keys;
    // The expiry index is append-only. Its cardinality is a monotonic revision.
    const licenseRevision = await this.db.command(redis => redis.zCard(licenseExpiry));
    const date = Date.parse(asOf);
    const cutoff = new Date(Math.min(lastDate, date + thresholdDays * dayMs)).toISOString().slice(0, 10);
    const candidates = [];
    let cursor = '-';
    for (;;) {
      const page = await this.db.command(redis => redis.sendCommand([
        'ZRANGEBYLEX', licenseExpiry, cursor, '[' + cutoff + ';', 'LIMIT', '0', '200'
      ]));
      for (const entry of page) {
        candidates.push({ id: randomUUID(), licenseId: entry.slice(11), days: (Date.parse(entry.slice(0, 10)) - date) / dayMs });
      }
      if (page.length < 200) return { licenseRevision, candidates };
      cursor = '(' + page.at(-1);
    }
  }

  async process({ jobId, generation }) {
    const id = jobId.toLowerCase();
    const value = await this.db.command(redis => redis.hGet(this.db.keys.jobs, id));
    if (value === null) throw new AppError(404, 'Job tidak ditemukan.', 'JOB_NOT_FOUND');
    const job = record(value);
    if (job.generation !== generation || job.status !== 'queued') return { status: 'ignored' };

    const parameters = { id, generation, now: new Date().toISOString(), maxAttempts: this.maxAttempts, resourceId: randomUUID() };
    try { parameters.payload = validate(job.kind, job.payload); }
    catch (error) {
      if (!(error instanceof AppError)) throw error;
      parameters.failure = { permanent: true, code: error.code, message: error.message };
    }
    if (parameters.payload && job.kind === 'license.scan') Object.assign(parameters, await this.scanCandidates(parameters.payload));

    return checked(await this.db.run('process', parameters, id));
  }
}
