import { config } from './config.js';
import { createDatabase } from './db.js';
import { Repository } from './repository.js';
import { Broker } from './queue.js';
import { startOutbox } from './outbox.js';
import { createApp } from './http.js';
import { log, startupDiagnostic, shutdownOnSignal } from './log.js';
import { prepareRuntime } from './startup.js';
let db, broker;
try {
  const options = config('web');
  db = createDatabase(options);
  broker = new Broker(options);
  await prepareRuntime({ db, broker, options });
  const server = createApp({ repository: new Repository(db,options), options, health: async () => {
    const [database,queue] = await Promise.all([db.command(redis => redis.ping(), 2000).then(() => true,() => false),broker.health().catch(() => false)]);
    return { database,queue };
  } });
  const outbox = startOutbox(db,broker,options.outboxIntervalMs);
  server.on('error',error => { log('web_listener_failed',startupDiagnostic(error)); process.exit(1); });
  server.listen(options.port,options.host,() => log('web_ready',{ host: options.host,port: options.port }));
  await shutdownOnSignal(async () => {
    const closed = new Promise(resolve => server.close(resolve));
    server.closeIdleConnections();
    await Promise.all([closed, outbox.stop()]);
    await broker.close(); db.close();
  });
} catch (error) { log('web_start_failed',startupDiagnostic(error)); if (broker) await broker.close().catch(() => {}); db?.close(); process.exitCode = 1; }
