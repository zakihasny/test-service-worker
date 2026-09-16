import { config } from './config.js';
import { createPool } from './db.js';
import { Repository } from './repository.js';
import { Broker } from './queue.js';
import { processMessage } from './processor.js';
import { log, startupDiagnostic, shutdownOnSignal } from './log.js';
import { prepareRuntime } from './startup.js';
let pool, broker;
const sources = []; const tasks = [];
try {
  const options = config('worker');
  pool = createPool(options);
  const repository = new Repository(pool, options);
  broker = new Broker(options);
  await prepareRuntime({ pool, broker, options });
  await broker.ensure();
  const consumer = await broker.client.consumers.get(broker.names.commands,broker.names.consumer);
  const quarantine = async (sequence, code) => broker.client.publish(broker.names.deadSubject,
    new TextEncoder().encode(JSON.stringify({ streamSequence: sequence, code })),
    { msgID: `invalid:${broker.names.commands}:${sequence}`, expect: { streamName: broker.names.dead } });
  for (let i = 0; i < options.concurrency; i++) {
    const messages = await consumer.consume({ max_messages: 1 });
    sources.push(messages);
    tasks.push((async () => { for await (const message of messages) await processMessage(message,repository,quarantine); })());
  }
  await shutdownOnSignal(async () => {
    sources.forEach(source => source.stop());
    await Promise.all(tasks);
    await broker.close(); await pool.end();
  });
  log('worker_ready', { concurrency: options.concurrency, consumer: broker.names.consumer });
  await Promise.all(tasks);
} catch (error) { log('worker_failed', startupDiagnostic(error)); process.exitCode = 1; }
finally { sources.forEach(source => source.stop()); await Promise.allSettled(tasks); if (broker) await broker.close().catch(() => {}); if (pool) await pool.end(); }
