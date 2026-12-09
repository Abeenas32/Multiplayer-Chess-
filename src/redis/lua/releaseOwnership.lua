-- Atomic ownership release (only if we still own it)
-- KEYS[1] = game:owner:{gameId}
-- ARGV[1] = instanceId
-- Returns: 1 if released, 0 otherwise

if redis.call('GET', KEYS[1]) == ARGV[1] then
  return redis.call('DEL', KEYS[1])
end
return 0
