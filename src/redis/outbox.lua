checkTypes('outbox', 'pending')
local now = timeMs()
if input.action == 'claim' then
  local next = redis.call('ZRANGEBYSCORE', keys.pending, '-inf', now, 'LIMIT', 0, 1)
  if #next == 0 then return response({}) end
  local row = get('outbox', next[1])
  if not row or row.published_at then corrupt() end
  row.claim_token = input.token
  row.lease_until = now + input.leaseMs
  put('outbox', row.id, row)
  stage('ZADD', keys.pending, row.lease_until, row.id)
  return commit({ row = row })
end

local row = get('outbox', input.id)
if not row or row.claim_token ~= input.token or row.lease_until <= now then return response({ stored = false }) end
row.claim_token, row.lease_until = nil, nil
row.attempts = row.attempts + 1
if input.sequence then
  row.published_at, row.stream_sequence = input.now, input.sequence
  put('outbox', row.id, row)
  stage('ZREM', keys.pending, row.id)
  return commit({ stored = true })
end

local delay = math.min(60, 2 ^ math.min(row.attempts, 6))
put('outbox', row.id, row)
stage('ZADD', keys.pending, now + 1000 * delay, row.id)
return commit({ stored = true, delaySeconds = delay })
