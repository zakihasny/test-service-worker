import { createHash } from 'node:crypto';
export class AppError extends Error {
  constructor(status, message, code = 'INVALID_INPUT') { super(message); this.status = status; this.code = code; }
}
export const kinds = ['site.create', 'employee.create', 'device.create', 'license.create', 'license.scan', 'report.generate'];
export function uuid(value) { return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value); }
function text(value, name, max = 120) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max || /[\x00-\x1f]/.test(value)) throw new AppError(400, `${name} wajib diisi, maksimal ${max} karakter.`);
  return value.trim();
}
function id(value, name, optional = false) {
  if (optional && (value === '' || value == null)) return null;
  if (!uuid(value)) throw new AppError(400, `${name} tidak valid.`);
  return value.toLowerCase();
}
export function date(value, name = 'Tanggal') {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new AppError(400, `${name} tidak valid.`);
  const parsed = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(+parsed) || parsed.toISOString().slice(0, 10) !== value || +value.slice(0, 4) < 2000) throw new AppError(400, `${name} tidak valid.`);
  return value;
}
export function validate(kind, raw) {
  if (!kinds.includes(kind) || !raw || typeof raw !== 'object' || Array.isArray(raw)) throw new AppError(400, 'Jenis pekerjaan atau payload tidak valid.');
  switch (kind) {
    case 'site.create': return { name: text(raw.name, 'Nama site'), city: text(raw.city, 'Kota') };
    case 'employee.create': {
      const email = text(raw.email, 'Email', 254).toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new AppError(400, 'Email tidak valid.');
      return { fullName: text(raw.fullName, 'Nama pegawai'), email, title: text(raw.title, 'Jabatan'), siteId: id(raw.siteId, 'Site') };
    }
    case 'device.create': return { assetTag: text(raw.assetTag, 'Asset tag', 64), name: text(raw.name, 'Nama device'), siteId: id(raw.siteId, 'Site'), employeeId: id(raw.employeeId, 'Pegawai', true) };
    case 'license.create': return { issuer: text(raw.issuer, 'Penerbit'), sku: text(raw.sku, 'SKU'), expiryDate: date(raw.expiryDate), siteId: id(raw.siteId, 'Site', true) };
    case 'license.scan': {
      const days = raw.thresholdDays ?? 30;
      if (!Number.isInteger(days) || days < 1 || days > 365) throw new AppError(400, 'Threshold harus 1–365 hari.');
      return { asOf: date(raw.asOf), thresholdDays: days };
    }
    case 'report.generate': return { asOf: date(raw.asOf) };
  }
}
export function idempotencyKey(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9:_.-]{8,160}$/.test(value)) throw new AppError(400, 'Idempotency-Key wajib 8–160 karakter.');
  return value;
}
export function fingerprint(kind, payload) { return createHash('sha256').update(JSON.stringify({ kind, payload })).digest('hex'); }
export function cronKey(kind, asOf) {
  if (!['license.scan', 'report.generate'].includes(kind)) throw new AppError(400, 'Pekerjaan Cron tidak didukung.');
  return `cron:${kind}:${date(asOf)}`;
}
export function commandEnvelope(raw) {
  if (!raw || !uuid(raw.jobId) || !Number.isSafeInteger(raw.generation) || raw.generation < 0) throw new AppError(400, 'Command envelope tidak valid.');
  return { jobId: raw.jobId, generation: raw.generation };
}
