-- Atomic game ownership claim with TTL
-- KEYS[1] = game:owner:{gameId}
-- ARGV[1] = instanceId
-- ARGV[2] = TTL seconds
-- Returns: 1 if claimed/renewed, 0 if owned by another instance

local owner = redis.call('GET', KEYS[1])
if owner then
  if owner == ARGV[1] then
    -- Renew our own lock
    redis.call('EXPIRE', KEYS[1], ARGV[2])
    return 1
  end
  return 0  -- Owned by another instance
end
redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[2])
return 1