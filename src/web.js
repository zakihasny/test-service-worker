import { config } from './config.js';
import { createPool } from './db.js';
import { Repository } from './repository.js';
import { Broker } from './queue.js';
import { startOutbox } from './outbox.js';
import { createApp } from './http.js';
import { log, startupDiagnostic, shutdownOnSignal } from './log.js';
import { prepareRuntime } from './startup.js';
let pool, broker;
try {
  const options = config('web');
  pool = createPool(options);
  broker = new Broker(options);
  await prepareRuntime({ pool, broker, options });
  const server = createApp({ repository: new Repository(pool,options), options, health: async () => {
    const [database,queue] = await Promise.all([pool.query('SELECT 1').then(() => true,() => false),broker.health().catch(() => false)]);
    return { database,queue };
  } });
  const outbox = startOutbox(pool,broker,options.outboxIntervalMs);
  server.on('error',error => { log('web_listener_failed',startupDiagnostic(error)); process.exit(1); });
  server.listen(options.port,options.host,() => log('web_ready',{ host: options.host,port: options.port }));
  await shutdownOnSignal(async () => {
    const closed = new Promise(resolve => server.close(resolve));
    server.closeIdleConnections();
    await Promise.all([closed, outbox.stop()]);
    await broker.close(); await pool.end();
  });
} catch (error) { log('web_start_failed',startupDiagnostic(error)); if (broker) await broker.close().catch(() => {}); if (pool) await pool.end(); process.exitCode = 1; }
