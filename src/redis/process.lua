checkTypes('jobs', 'events', 'queued', 'failed')
local job = get('jobs', input.id)
if not job then return response({ error = 'JOB_NOT_FOUND' }) end
if job.generation ~= input.generation or job.status ~= 'queued' then return response({ status = 'ignored' }) end
local attempts = job.attempts + 1
local now = timeMs()

local function failure(code, message, permanent)
  local terminal = permanent or attempts >= input.maxAttempts
  job.attempts = attempts
  job.status = terminal and 'failed' or 'queued'
  job.error_code, job.error_message = code, message
  job.completed_at = terminal and input.now or cjson.null
  local row
  if terminal then row = prepareOutbox(job, 'dead') end
  put('jobs', job.id, job)
  event(terminal and 'failed' or 'retry', { code = code, attempts = attempts, generation = job.generation })
  if terminal then
    stage('SREM', keys.queued, job.id)
    stage('SADD', keys.failed, job.id)
    enqueue(row, now)
  end
  return commit({ status = job.status == 'queued' and 'retry' or 'failed', delayMs = math.min(60000, 1000 * 2 ^ attempts) })
end

if input.failure then
  return failure(input.failure.code, input.failure.message, input.failure.permanent)
end

local function missingReference()
  return failure('REFERENCE_NOT_FOUND', 'Site atau pegawai rujukan tidak ditemukan.', true)
end

local function duplicateRecord()
  return failure('DUPLICATE_RECORD', 'Data dengan identitas tersebut sudah ada.', true)
end

local function checkRecordSlot(records, id)
  if redis.call('HEXISTS', keys[records], id) == 1 then corrupt() end
end

local p, id = input.payload, input.resourceId
local result = { id = id }
if job.kind == 'site.create' then
  checkTypes('sites', 'siteNames', 'siteOrder')
  if redis.call('HEXISTS', keys.siteNames, p.name) == 1 then return duplicateRecord() end
  checkRecordSlot('sites', id)
  put('sites', id, { id = id, name = p.name, city = p.city, created_at = input.now })
  stage('HSET', keys.siteNames, p.name, id)
  stage('ZADD', keys.siteOrder, 0, p.name .. string.char(0) .. id)
elseif job.kind == 'employee.create' then
  checkTypes('sites', 'employees', 'emails', 'employeeOrder')
  if redis.call('HEXISTS', keys.emails, p.email) == 1 then return duplicateRecord() end
  if redis.call('HEXISTS', keys.sites, p.siteId) == 0 then return missingReference() end
  checkRecordSlot('employees', id)
  put('employees', id, { id = id, full_name = p.fullName, email = p.email, title = p.title, site_id = p.siteId })
  stage('HSET', keys.emails, p.email, id)
  stage('ZADD', keys.employeeOrder, now, id)
elseif job.kind == 'device.create' then
  checkTypes('sites', 'employees', 'devices', 'assetTags', 'deviceOrder')
  if p.employeeId ~= cjson.null then
    local employee = get('employees', p.employeeId)
    if not employee or employee.site_id ~= p.siteId then
      return failure('SITE_MISMATCH', 'Pegawai dan device harus berada di site yang sama.', true)
    end
  end
  if redis.call('HEXISTS', keys.assetTags, p.assetTag) == 1 then return duplicateRecord() end
  if redis.call('HEXISTS', keys.sites, p.siteId) == 0 then return missingReference() end
  checkRecordSlot('devices', id)
  put('devices', id, { id = id, asset_tag = p.assetTag, name = p.name, site_id = p.siteId, employee_id = p.employeeId })
  stage('HSET', keys.assetTags, p.assetTag, id)
  stage('ZADD', keys.deviceOrder, now, id)
elseif job.kind == 'license.create' then
  checkTypes('sites', 'licenses', 'licenseExpiry')
  if p.siteId ~= cjson.null and redis.call('HEXISTS', keys.sites, p.siteId) == 0 then return missingReference() end
  checkRecordSlot('licenses', id)
  put('licenses', id, { id = id, issuer = p.issuer, sku = p.sku, expiry_date = p.expiryDate, site_id = p.siteId })
  stage('ZADD', keys.licenseExpiry, 0, p.expiryDate .. ':' .. id)
elseif job.kind == 'license.scan' then
  checkTypes('licenseExpiry', 'alerts', 'alertOrder', 'alertIdentities')
  if redis.call('ZCARD', keys.licenseExpiry) ~= input.licenseRevision then
    return failure('PROCESSING_ERROR', 'Pemrosesan belum berhasil. Periksa log operasional.', false)
  end
  local alerts = {}
  for _, candidate in ipairs(input.candidates) do
    local identity = candidate.licenseId .. ':' .. p.asOf .. ':' .. p.thresholdDays
    if redis.call('HEXISTS', keys.alertIdentities, identity) == 0 then
      checkRecordSlot('alerts', candidate.id)
      alerts[#alerts + 1] = {
        identity = identity, id = candidate.id, license_id = candidate.licenseId,
        as_of = p.asOf, days_remaining = candidate.days, created_at = input.now
      }
    end
  end
  for _, alert in ipairs(alerts) do
    local identity = alert.identity
    alert.identity = nil
    put('alerts', alert.id, alert)
    stage('ZADD', keys.alertOrder, now, alert.id)
    stage('HSET', keys.alertIdentities, identity, alert.id)
  end
  result = { matched = #input.candidates, alertsCreated = #alerts, asOf = p.asOf }
elseif job.kind == 'report.generate' then
  checkTypes('sites', 'employees', 'devices', 'licenses', 'licenseExpiry', 'reports', 'reportOrder')
  checkRecordSlot('reports', id)
  local summary = {
    employees = redis.call('HLEN', keys.employees), devices = redis.call('HLEN', keys.devices),
    sites = redis.call('HLEN', keys.sites), licenses = redis.call('HLEN', keys.licenses),
    expired_licenses = redis.call('ZLEXCOUNT', keys.licenseExpiry, '-', '(' .. p.asOf .. ':')
  }
  put('reports', id, { id = id, as_of = p.asOf, summary = summary, created_at = input.now })
  stage('ZADD', keys.reportOrder, now, id)
  result.asOf, result.summary = p.asOf, summary
else
  corrupt()
end

job.status, job.attempts, job.result = 'completed', attempts, result
job.error_code, job.error_message, job.completed_at = cjson.null, cjson.null, input.now
put('jobs', job.id, job)
stage('SREM', keys.queued, job.id)
event('completed', { generation = job.generation })
return commit({ status = 'completed', result = result })
