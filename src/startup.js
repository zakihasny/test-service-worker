import { migrate } from './migrate.js';
import { assertSchema } from './db.js';
import { setupQueue } from './queue.js';
import { log } from './log.js';

// Optional alternative for platforms without a one-off/pre-deploy command.
// Defaults remain off; runtime accounts do not normally need management rights.
export async function prepareRuntime({ pool, broker, options }, tasks = { migrate, assertSchema, setupQueue, log }) {
  if (options.runMigrationsOnStart === true) {
    tasks.log('startup_migration_started');
    await tasks.migrate(pool);
    tasks.log('startup_migration_completed');
  }
  await tasks.assertSchema(pool);
  if (options.queueAutoSetup === true) {
    tasks.log('startup_queue_setup_started');
    await tasks.setupQueue(await broker.ensure(), options.namespace);
    tasks.log('startup_queue_setup_completed');
  }
}
