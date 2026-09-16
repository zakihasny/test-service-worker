import { commandEnvelope } from './validation.js';
import { log, safeCode } from './log.js';
export async function processMessage(message, repository, quarantine) {
  let command;
  try { command = commandEnvelope(JSON.parse(new TextDecoder().decode(message.data))); }
  catch {
    // Quarantine metadata, not the potentially sensitive/untrusted raw payload.
    try { await quarantine(message.seq, 'INVALID_ENVELOPE'); message.term(); }
    catch { message.nak(10000); }
    return;
  }
  const heartbeat = setInterval(() => { try { message.working(); } catch {} }, 10000);
  heartbeat.unref?.();
  try {
    message.working();
    const result = await repository.process(command);
    if (result.status === 'retry') message.nak(result.delayMs);
    else message.ack();
    log('job_processed', { jobId: command.jobId, generation: command.generation, status: result.status });
  } catch (error) {
    if (error?.code === 'JOB_NOT_FOUND') {
      try { await quarantine(message.seq,'JOB_NOT_FOUND'); message.term(); } catch { message.nak(10000); }
    } else message.nak(10000);
    log('job_processing_error', { jobId: command.jobId, code: safeCode(error) });
  } finally { clearInterval(heartbeat); }
}
