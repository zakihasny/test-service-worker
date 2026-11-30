checkTypes('schema')
local version = redis.call('HGET', keys.schema, 'version')
if version then
  return response({ version = version, checksum = redis.call('HGET', keys.schema, 'checksum') })
end
for _, key in ipairs(KEYS) do
  if redis.call('EXISTS', key) ~= 0 then corrupt() end
end
stage('HSET', keys.schema, 'version', input.version, 'checksum', input.checksum, 'applied_at', input.now)
return commit({ version = input.version, checksum = input.checksum, applied = true })
