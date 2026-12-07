-- Redis-backed token bucket rate limiter (atomic)
-- KEYS[1] = ratelimit:{prefix}:{identifier}
-- ARGV[1] = capacity (max tokens)
-- ARGV[2] = refillRate (tokens per millisecond)
-- ARGV[3] = cost (tokens to consume)
-- ARGV[4] = nowMs (current timestamp in milliseconds)
-- Returns: {allowed (0/1), remaining, retryAfterMs}

local key = KEYS[1]
local capacity = tonumber(ARGV[1])
local refillRate = tonumber(ARGV[2])
local cost = tonumber(ARGV[3])
local nowMs = tonumber(ARGV[4])

local bucket = redis.call('HMGET', key, 'tokens', 'lastRefill')
local tokens = tonumber(bucket[1])
local lastRefill = tonumber(bucket[2])

if tokens == nil or lastRefill == nil then
  -- New bucket: full capacity
  tokens = capacity
  lastRefill = nowMs
else
  -- Refill based on elapsed time
  local elapsed = nowMs - lastRefill
  local newTokens = tokens + (elapsed * refillRate)
  tokens = math.min(capacity, newTokens)
  lastRefill = nowMs
end

local allowed = 0
local remaining = tokens
local retryAfterMs = 0

if tokens >= cost then
  tokens = tokens - cost
  allowed = 1
  remaining = tokens
else
  -- Calculate time until enough tokens
  local needed = cost - tokens
  retryAfterMs = math.ceil(needed / refillRate)
  remaining = 0
end

-- Save bucket state
redis.call('HMSET', key, 'tokens', tokens, 'lastRefill', lastRefill)
-- Expire after 2x refill time or 1 hour, whichever is less
local ttl = math.min(math.ceil(capacity / refillRate / 1000) * 2, 3600)
redis.call('EXPIRE', key, ttl)

return {allowed, math.floor(remaining), retryAfterMs}