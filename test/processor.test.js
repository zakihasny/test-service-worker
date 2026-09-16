import test from 'node:test';
import assert from 'node:assert/strict';
import { processMessage } from '../src/processor.js';
import { trigger } from '../src/cron.js';
const jobId='ab8198b2-5339-4cae-850d-81e3e9d00a2b';
function message(raw={jobId,generation:0}) {
  const calls=[];
  return { calls,seq:12,data:Buffer.from(typeof raw==='string'?raw:JSON.stringify(raw)),
    ack:()=>calls.push('ack'),nak:delay=>calls.push(['nak',delay]),term:()=>calls.push('term'),working:()=>calls.push('working') };
}
test('ACK follows durable completion, not start of processing',async()=>{
  const m=message();let finish;
  const running=processMessage(m,{process:()=>new Promise(resolve=>{finish=resolve;})},()=>assert.fail());
  assert.deepEqual(m.calls,['working']);finish({status:'completed'});await running;
  assert.deepEqual(m.calls,['working','ack']);
});
test('terminal failure and stale delivery ACK; transient failure NAKs',async()=>{
  for(const status of ['failed','ignored','retry']) {
    const m=message();await processMessage(m,{process:async()=>({status,delayMs:2000})},()=>assert.fail());
    assert.deepEqual(m.calls,['working',status==='retry'?['nak',2000]:'ack']);
  }
});
test('DB outage must never ACK a job',async()=>{
  const m=message();await processMessage(m,{process:async()=>{throw Error('database unavailable');}},()=>assert.fail());
  assert.deepEqual(m.calls,['working',['nak',10000]]);
});
test('malformed messages terminate only after quarantine publication',async()=>{
  const m=message('invalid JSON');
  await processMessage(m,{process:()=>assert.fail()},async(seq,code)=>{assert.equal(seq,12);assert.equal(code,'INVALID_ENVELOPE');m.calls.push('quarantined');});
  assert.deepEqual(m.calls,['quarantined','term']);
});
test('quarantine outage preserves malformed and unknown jobs for redelivery',async()=>{
  const invalid=message('invalid');await processMessage(invalid,{},async()=>{throw Error();});
  assert.deepEqual(invalid.calls,[['nak',10000]]);
  const unknown=message();await processMessage(unknown,{process:async()=>{throw Object.assign(Error(),{code:'JOB_NOT_FOUND'});}},async()=>{throw Error();});
  assert.deepEqual(unknown.calls,['working',['nak',10000]]);
});
test('Cron retries uncertain delivery with identical day and no redirects',async()=>{
  const calls=[],delays=[];
  const result=await trigger({webUrl:'https://example.invalid',cronSecret:'test-only'},'license.scan','2026-09-16',async(url,options)=>{
    calls.push({url:String(url),options});
    return new Response(calls.length===1?'{}':'{"id":"job","duplicate":true}',{status:calls.length===1?503:202});
  },async ms=>delays.push(ms));
  assert.equal(result.duplicate,true);assert.deepEqual(delays,[1000]);assert.equal(calls[0].options.body,calls[1].options.body);
  assert.equal(calls[0].url,'https://example.invalid/api/cron/license.scan');assert.equal(calls[0].options.redirect,'error');
});
test('Cron refuses permanent errors and unsafe origins without retry',async()=>{
  let count=0;
  await assert.rejects(trigger({webUrl:'https://example.invalid',cronSecret:'x'},'report.generate','2026-09-16',async()=>{count++;return new Response('{}',{status:401});},()=>assert.fail()),{code:'CRON_REJECTED'});
  assert.equal(count,1);
  for(const webUrl of ['file:///tmp','https://user:secret@example.invalid','https://example.invalid/path']) await assert.rejects(trigger({webUrl,cronSecret:'x'},'license.scan','2026-09-16',()=>assert.fail()));
});
