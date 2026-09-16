import { config } from './config.js';
import { Broker, setupQueue } from './queue.js';
import { log, startupDiagnostic } from './log.js';
const options = config('queue-setup');
const broker = new Broker(options);
try { await setupQueue(await broker.ensure(), options.namespace); log('queue_setup_completed'); }
catch (error) { log('queue_setup_failed', startupDiagnostic(error)); process.exitCode = 1; }
finally { await broker.close(); }
