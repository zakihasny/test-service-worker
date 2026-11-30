import { transaction } from './db.js';
import { setTimeout as sleep } from 'node:timers/promises';
import { log, safeCode } from './log.js';
export async function relayOne(pool, broker) {
  return transaction(pool, async client => {
    const row = (await client.query(`SELECT * FROM outbox WHERE published_at IS NULL AND available_at <= CURRENT_TIMESTAMP(3)
      ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED`)).rows[0];
    if (!row) return false;
    let acknowledgment;
    try {
      acknowledgment = await broker.publish(row);
      if (!Number.isSafeInteger(acknowledgment?.seq) || acknowledgment.seq < 1) throw new Error('Missing PubAck sequence');
    }
    catch {
      const delay = Math.min(60, 2 ** Math.min(row.attempts + 1, 6));
      await client.query('UPDATE outbox SET attempts = attempts + 1, available_at = TIMESTAMPADD(SECOND, ?, CURRENT_TIMESTAMP(3)) WHERE id = ?', [delay, row.id]);
      log('outbox_publish_retry', { outboxId: row.id, delaySeconds: delay });
      return false;
    }
    await client.query('UPDATE outbox SET published_at = CURRENT_TIMESTAMP(3), attempts = attempts + 1, stream_sequence = ? WHERE id = ?', [String(acknowledgment.seq), row.id]);
    return true;
  });
}
export function startOutbox(pool, broker, interval) {
  const stop = new AbortController();
  const done = (async () => {
    while (!stop.signal.aborted) {
      try { if (await relayOne(pool,broker)) continue; }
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
