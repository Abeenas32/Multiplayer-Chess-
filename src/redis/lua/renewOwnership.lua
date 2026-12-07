-- Atomic game ownership renewal
-- KEYS[1] = game:owner:{gameId}
-- ARGV[1] = instanceId
-- ARGV[2] = TTL seconds
-- Returns: 1 if renewed, 0 if not owner (or key doesn't exist)

local owner = redis.call('GET', KEYS[1])
if owner == ARGV[1] then
  redis.call('EXPIRE', KEYS[1], ARGV[2])
  return 1
end
return 0