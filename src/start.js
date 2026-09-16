import { appRole } from './config.js';
import { log, startupDiagnostic } from './log.js';

// Fixed entrypoints only: environment values must never become executable commands.
try {
  if (appRole() === 'worker') await import('./worker.js');
  else await import('./web.js');
} catch (error) {
  log('service_start_failed', startupDiagnostic(error));
  process.exitCode = 1;
}
