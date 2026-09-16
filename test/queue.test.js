import test from 'node:test';
import assert from 'node:assert/strict';
import { JetStreamApiCodes, RetentionPolicy, DiscardPolicy } from '@nats-io/jetstream';
import { setupQueue, Broker } from '../src/queue.js';
function manager() {
  const streams=new Map(),consumers=new Map();
  return {streamConfigs:streams,consumerConfigs:consumers,
    streams:{info:async name=>{if(!streams.has(name))throw {code:JetStreamApiCodes.StreamNotFound};return {config:streams.get(name)};},add:async config=>streams.set(config.name,config)},
    consumers:{info:async(stream,name)=>{if(!consumers.has(name))throw {code:JetStreamApiCodes.ConsumerNotFound};return {config:consumers.get(name)};},add:async(stream,config)=>consumers.set(config.durable_name,config)}};
}
test('bootstrap creates durable streams with non-expiring reject-new command retention',async()=>{
  const m=manager();const names=await setupQueue({},'test_ops',async()=>m);
  const commands=m.streamConfigs.get(names.commands),dead=m.streamConfigs.get(names.dead);
  assert.equal(commands.retention,RetentionPolicy.Workqueue);assert.equal(commands.discard,DiscardPolicy.New);assert.equal(commands.max_age,0);
  assert.equal(dead.retention,RetentionPolicy.Limits);assert.equal(dead.max_age,7*24*3600*1e9);
  assert.equal(m.consumerConfigs.get(names.consumer).max_deliver,-1);
  await setupQueue({},'test_ops',async()=>m);assert.equal(m.streamConfigs.size,2);assert.equal(m.consumerConfigs.size,1);
});
test('bootstrap fails on permissions and incompatible existing resources',async()=>{
  const m=manager();const names=await setupQueue({},'test_ops',async()=>m);
  m.streamConfigs.get(names.commands).max_age=1;
  await assert.rejects(setupQueue({},'test_ops',async()=>m),/incompatible/);
  m.streamConfigs.get(names.commands).max_age=0;m.consumerConfigs.get(names.consumer).max_deliver=5;
  await assert.rejects(setupQueue({},'test_ops',async()=>m),/incompatible/);
  m.streams.info=async()=>{throw Object.assign(Error('denied'),{code:403});};
  await assert.rejects(setupQueue({},'test_ops',async()=>m),{code:403});
});
test('publisher routes by channel with stable generation-aware deduplication ID',async()=>{
  const broker=new Broker({namespace:'test_ops'});const calls=[];broker.ensure=async()=>{};
  broker.client={publish:async(...args)=>{calls.push(args);return {seq:9};}};
  for(const channel of ['commands','dead']) {
    const result=await broker.publish({job_id:'job',generation:2,channel,payload:{jobId:'job',generation:2}});assert.equal(result.seq,9);
  }
  assert.equal(calls[0][0],'test_ops.commands');assert.equal(calls[1][0],'test_ops.dead');
  assert.equal(calls[0][2].msgID,'job:commands:2');assert.equal(calls[1][2].expect.streamName,'TEST_OPS_DEAD');
});
test('concurrent bootstrap tolerates a compatible resource created after the initial lookup',async()=>{
  const m=manager();
  for (const collection of [m.streams,m.consumers]) {
    const add=collection.add;
    collection.add=async(...args)=>{await add(...args);throw Error('Concurrent creation');};
  }
  await setupQueue({},'test_ops',async()=>m);
  assert.equal(m.streamConfigs.size,2);assert.equal(m.consumerConfigs.size,1);
});
test('concurrent bootstrap refuses an incompatible stream without changing it',async()=>{
  const m=manager();const add=m.streams.add;
  m.streams.add=async config=>{await add({...config,max_age:1});throw Error('Concurrent creation');};
  await assert.rejects(setupQueue({},'test_ops',async()=>m),{code:'QUEUE_INCOMPATIBLE'});
  assert.equal(m.streamConfigs.get('TEST_OPS_COMMANDS').max_age,1);
});
test('concurrent bootstrap refuses an incompatible durable consumer',async()=>{
  const m=manager();const add=m.consumers.add;
  m.consumers.add=async(stream,config)=>{await add(stream,{...config,max_deliver:5});throw Error('Concurrent creation');};
  await assert.rejects(setupQueue({},'test_ops',async()=>m),{code:'QUEUE_INCOMPATIBLE'});
});
test('bootstrap retains original create errors when resource cannot be found afterward',async()=>{
  for (const kind of ['streams','consumers']) {
    const m=manager(),failure=Object.assign(Error('Denied'),{code:403});
    m[kind].add=async()=>{throw failure;};
    await assert.rejects(setupQueue({},'test_ops',async()=>m),error=>error===failure);
  }
});
