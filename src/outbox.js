import { transaction } from './db.js';
import { log, safeCode, sleep } from './log.js';
export async function relayOne(pool, broker) {
  return transaction(pool, async client => {
    const row = (await client.query(`SELECT * FROM operations.outbox WHERE published_at IS NULL AND available_at<=now()
      ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED`)).rows[0];
    if (!row) return false;
    let acknowledgment;
    try { acknowledgment = await broker.publish(row); }
    catch {
      const delay = Math.min(60, 2 ** Math.min(row.attempts + 1, 6));
      await client.query("UPDATE operations.outbox SET attempts=attempts+1,available_at=now()+($2::int*interval '1 second') WHERE id=$1", [row.id,delay]);
      log('outbox_publish_retry', { outboxId: row.id, delaySeconds: delay });
      return false;
    }
    await client.query('UPDATE operations.outbox SET published_at=now(),attempts=attempts+1,stream_sequence=$2 WHERE id=$1', [row.id,acknowledgment.seq]);
    return true;
  });
}
export function startOutbox(pool, broker, interval) {
  let stopped = false;
  const done = (async () => {
    while (!stopped) {
      try { if (await relayOne(pool,broker)) continue; }
      catch (error) { log('outbox_error', { code: safeCode(error) }); }
      if (!stopped) await sleep(interval);
    }
  })();
  return { stop: async () => { stopped = true; await done; } };
}
