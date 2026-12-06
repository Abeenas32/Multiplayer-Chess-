-- Atomic refresh token rotation
-- KEYS[1] = old token key (refresh:{tokenHash})
-- KEYS[2] = user refresh token set key (user:refresh:{userId})
-- KEYS[3] = new token key (refresh:{newTokenHash})
-- ARGV[1] = new token hash
-- ARGV[2] = userId
-- ARGV[3] = TTL in seconds

-- Check if old token exists and get userId
local oldUserId = redis.call('GET', KEYS[1])
if not oldUserId then
  return {0, 'invalid_refresh_token'}
end

-- Verify the token belongs to the expected user
if oldUserId ~= ARGV[2] then
  return {0, 'token_user_mismatch'}
end

-- Atomic: delete old token, remove from user set, add new token
redis.call('DEL', KEYS[1])
redis.call('SREM', KEYS[2], KEYS[1])
redis.call('SET', KEYS[3], ARGV[2], 'EX', ARGV[3])
redis.call('SADD', KEYS[2], KEYS[3])

return {1, 'ok'}