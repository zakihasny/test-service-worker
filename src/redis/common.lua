local keys, types = {}, {}
for i, descriptor in ipairs(cjson.decode(ARGV[1])) do
  keys[descriptor[1]] = KEYS[i]
  types[descriptor[1]] = descriptor[2]
end
local input = cjson.decode(ARGV[2])
local writes = {}

local function corrupt()
  error('STATE_CORRUPT Redis storage is inconsistent', 0)
end

-- Redis does not roll back writes after a script error. Validate key types and
-- build records before the first write in each transition.
local function checkTypes(...)
  for _, name in ipairs({...}) do
    local kind = redis.call('TYPE', keys[name]).ok
    if kind ~= 'none' and kind ~= types[name] then corrupt() end
  end
end

local function stage(...)
  writes[#writes + 1] = {...}
end

local function commit(value)
  local encoded = cjson.encode(value)
  for _, command in ipairs(writes) do
    if not redis.acl_check_cmd(unpack(command)) then
      error('NOPERM Redis ACL denied an application write', 0)
    end
  end
  for _, command in ipairs(writes) do redis.call(unpack(command)) end
  return encoded
end

local function get(name, id)
  local value = redis.call('HGET', keys[name], id)
  if value then return cjson.decode(value) end
end

local function put(name, id, value)
  stage('HSET', keys[name], id, cjson.encode(value))
end

local function timeMs()
  local time = redis.call('TIME')
  return tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
end

local function event(name, details)
  stage('LPUSH', keys.events, cjson.encode({
    event = name, details = details, created_at = input.now
  }))
end

local function prepareOutbox(job, channel)
  checkTypes('outbox', 'pending')
  local id = job.id .. ':' .. channel .. ':' .. job.generation
  if redis.call('HEXISTS', keys.outbox, id) == 1 or redis.call('ZSCORE', keys.pending, id) then corrupt() end
  local payload = { jobId = job.id, generation = job.generation }
  if channel == 'dead' then
    payload.kind, payload.errorCode = job.kind, job.error_code
  end
  return { id = id, job_id = job.id, channel = channel, generation = job.generation, attempts = 0, payload = payload }
end

local function enqueue(row, due)
  put('outbox', row.id, row)
  stage('ZADD', keys.pending, due, row.id)
end

local function response(value)
  return cjson.encode(value)
end
