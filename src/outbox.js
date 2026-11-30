import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { log, safeCode } from './log.js';

export async function relayOne(db, broker) {
  const token = randomUUID();
  const { row } = await db.run('outbox', { action: 'claim', token, leaseMs: 30000 });
  if (!row) return false;

  let sequence;
  let timer;
  try {
    const deadline = new Promise(resolve => { timer = setTimeout(resolve, 10000); timer.unref?.(); });
    const acknowledgment = await Promise.race([broker.publish(row), deadline]);
    if (Number.isSafeInteger(acknowledgment?.seq) && acknowledgment.seq > 0) sequence = acknowledgment.seq;
  } catch {
    // A missing PubAck may still mean that JetStream received the message.
  } finally { clearTimeout(timer); }

  const { stored, delaySeconds } = await db.run('outbox', {
    action: 'finish', id: row.id, token, sequence, now: new Date().toISOString()
  });
  if (stored && delaySeconds) log('outbox_publish_retry', { outboxId: row.id, delaySeconds });
  return stored && sequence !== undefined;
}

export function startOutbox(db, broker, interval) {
  const stop = new AbortController();
  const done = (async () => {
    while (!stop.signal.aborted) {
      try { if (await relayOne(db, broker)) continue; }
      catch (error) { log('outbox_error', { code: safeCode(error) }); }
      if (!stop.signal.aborted) {
        await sleep(interval, undefined, { signal: stop.signal }).catch(error => {
          if (error.name !== 'AbortError') throw error;
        });
      }
    }
  })();
  return { stop: async () => { stop.abort(); await done; } };
}
