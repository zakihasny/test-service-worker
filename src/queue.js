import { connect } from '@nats-io/transport-node';
import { jetstream, jetstreamManager, AckPolicy, RetentionPolicy, StorageType, DiscardPolicy, JetStreamApiCodes } from '@nats-io/jetstream';

export function natsOptions(value) {
  const endpoints = String(value || '').split(',').map(v => v.trim()).filter(Boolean);
  if (!endpoints.length) throw new Error('NATS_URL is required');
  const servers = []; let auth; let tls;
  for (const endpoint of endpoints) {
    let url;
    try { url = new URL(endpoint); } catch { throw new Error('Invalid NATS_URL'); }
    if (!['nats:', 'tls:'].includes(url.protocol) || !url.hostname || url.search || url.hash || !['','/'].includes(url.pathname)) throw new Error('Invalid NATS_URL');
    if (url.port && (!/^\d+$/.test(url.port) || Number(url.port) < 1 || Number(url.port) > 65535)) throw new Error('Invalid NATS port');
    const secure = url.protocol === 'tls:';
    if (tls !== undefined && tls !== secure) throw new Error('Mixed NATS protocols are not supported');
    tls = secure;
    let user, pass;
    try { user = decodeURIComponent(url.username); pass = decodeURIComponent(url.password); } catch { throw new Error('Invalid NATS credential encoding'); }
    if (pass && !user) throw new Error('Invalid NATS credentials');
    const credentials = pass ? { user, pass } : user ? { token: user } : undefined;
    if (credentials && auth && JSON.stringify(credentials) !== JSON.stringify(auth)) throw new Error('NATS credentials must match across endpoints');
    if (credentials) auth = credentials;
    servers.push(`${url.hostname}:${url.port || 4222}`);
  }
  return { servers, ...auth, ...(tls ? { tls: {} } : {}) };
}
export function queueNames(namespace) {
  if (!/^[a-z][a-z0-9_-]{0,30}$/.test(namespace)) throw new Error('Invalid namespace');
  return { commands: `${namespace.toUpperCase()}_COMMANDS`, dead: `${namespace.toUpperCase()}_DEAD`, subject: `${namespace}.commands`, deadSubject: `${namespace}.dead`, consumer: `${namespace}-worker-v1` };
}
async function ensureResource(info, add, missingCode, validate) {
  let existing;
  try { existing = await info(); }
  catch (error) { if (Number(error.code) !== missingCode) throw error; }
  if (existing) { validate(existing.config); return; }
  try { await add(); }
  catch (error) {
    // Another replica may have created the same resource after our lookup.
    // A timeout may also follow a successful creation. Re-read, never overwrite.
    try { existing = await info(); } catch { throw error; }
    validate(existing.config);
  }
}
function incompatible(message) { return Object.assign(new Error(message), { code: 'QUEUE_INCOMPATIBLE' }); }
export async function setupQueue(connection, namespace, managerFactory = jetstreamManager) {
  const manager = await managerFactory(connection);
  const names = queueNames(namespace);
  for (const [name, subject, retention] of [[names.commands,names.subject,RetentionPolicy.Workqueue],[names.dead,names.deadSubject,RetentionPolicy.Limits]]) {
    await ensureResource(() => manager.streams.info(name), () => manager.streams.add({ name, subjects: [subject], retention, storage: StorageType.File,
      discard: retention === RetentionPolicy.Workqueue ? DiscardPolicy.New : DiscardPolicy.Old,
      max_bytes: 100 * 1024 * 1024, max_age: retention === RetentionPolicy.Workqueue ? 0 : 7 * 24 * 3600 * 1e9, duplicate_window: 120 * 1e9 }),
    JetStreamApiCodes.StreamNotFound, c => {
      if (c.retention !== retention || c.storage !== StorageType.File || !Array.isArray(c.subjects) || c.subjects.length !== 1 || c.subjects[0] !== subject || (retention === RetentionPolicy.Workqueue && (c.discard !== DiscardPolicy.New || c.max_age !== 0))) throw incompatible('Existing stream configuration is incompatible');
    });
  }
  await ensureResource(() => manager.consumers.info(names.commands,names.consumer), () => manager.consumers.add(names.commands,{ durable_name: names.consumer, ack_policy: AckPolicy.Explicit, filter_subject: names.subject, ack_wait: 60 * 1e9, max_deliver: -1, max_ack_pending: 100 }),
    JetStreamApiCodes.ConsumerNotFound, c => {
      if (c.ack_policy !== AckPolicy.Explicit || c.filter_subject !== names.subject || c.deliver_subject || c.max_deliver !== -1) throw incompatible('Existing consumer configuration is incompatible');
    });
  return names;
}
export class Broker {
  constructor(options) { this.options = options; this.names = queueNames(options.namespace); this.connection = null; this.client = null; this.connecting = null; }
  async ensure() {
    if (this.connection && !this.connection.isClosed()) return this.connection;
    if (!this.connecting) this.connecting = connect({ ...natsOptions(this.options.natsUrl), name: `operations-${this.options.role}`, timeout: 3000, maxReconnectAttempts: -1, reconnectTimeWait: 2000 }).then(connection => {
      this.connection = connection; this.client = jetstream(connection, { timeout: 3000 }); return connection;
    }).finally(() => { this.connecting = null; });
    return this.connecting;
  }
  async publish(row) {
    await this.ensure();
    const dead = row.channel === 'dead';
    return this.client.publish(dead ? this.names.deadSubject : this.names.subject, new TextEncoder().encode(JSON.stringify(row.payload)), {
      msgID: `${row.job_id}:${row.channel}:${row.generation}`, timeout: 3000, expect: { streamName: dead ? this.names.dead : this.names.commands }
    });
  }
  async health() {
    const connection = await this.ensure();
    let timeout;
    try { await Promise.race([connection.flush(), new Promise((_,reject) => { timeout = setTimeout(() => reject(new Error('Queue timeout')), 2000); })]); return true; }
    finally { clearTimeout(timeout); }
  }
  async close() { if (this.connection && !this.connection.isClosed()) await this.connection.drain(); }
}
