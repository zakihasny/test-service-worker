checkTypes('jobs', 'events', 'queued', 'failed')
if input.action == 'submit' then
  checkTypes('idempotency', 'jobOrder')
  local previous = redis.call('HGET', keys.idempotency, input.key)
  if previous then
    local job = get('jobs', previous)
    if not job then corrupt() end
    if job.fingerprint ~= input.hash then return response({ error = 'IDEMPOTENCY_CONFLICT' }) end
    return response({ job = job, duplicate = true })
  end

  if redis.call('HEXISTS', keys.jobs, input.id) == 1 or redis.call('EXISTS', keys.events) == 1 then corrupt() end
  local job = {
    id = input.id, kind = input.kind, fingerprint = input.hash, payload = input.payload,
    status = 'queued', attempts = 0, generation = 0, created_at = input.now,
    result = cjson.null, error_code = cjson.null, error_message = cjson.null, completed_at = cjson.null
  }
  local row = prepareOutbox(job, 'commands')
  local now = timeMs()
  put('jobs', job.id, job)
  stage('HSET', keys.idempotency, input.key, job.id)
  stage('ZADD', keys.jobOrder, now, job.id)
  stage('SADD', keys.queued, job.id)
  enqueue(row, now)
  event('queued', {})
  return commit({ job = job, duplicate = false })
end

local job = get('jobs', input.id)
if not job then return response({ error = 'JOB_NOT_FOUND' }) end
if job.status ~= 'failed' then return response({ error = 'NOT_FAILED' }) end
job.status, job.attempts, job.generation = 'queued', 0, job.generation + 1
job.error_code, job.error_message, job.completed_at, job.result = cjson.null, cjson.null, cjson.null, cjson.null
local row = prepareOutbox(job, 'commands')
local now = timeMs()
put('jobs', job.id, job)
stage('SREM', keys.failed, job.id)
stage('SADD', keys.queued, job.id)
enqueue(row, now)
event('manual_retry', { generation = job.generation })
return commit({ job = job })
