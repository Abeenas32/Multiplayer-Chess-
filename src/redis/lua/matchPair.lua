-- matchPair.lua
-- Atomic matchmaking: finds and removes a pair of players within rating window
-- KEYS[1] = waiting sorted set key (e.g., "queue:blitz")
-- KEYS[2] = players hash prefix (e.g., "queue:players:")
-- ARGV[1] = max rating diff (window)
-- ARGV[2] = min rating
-- ARGV[3] = max rating
-- Returns: {userId1, userId2, rating1, rating2} or nil

local waitingKey = KEYS[1]
local playersPrefix = KEYS[2]
local maxDiff = tonumber(ARGV[1])
-- Bounds are passed through as strings so "-inf"/"+inf" work
local minRating = ARGV[2]
local maxRating = ARGV[3]

-- Get up to 100 candidates within rating range
local candidates = redis.call('ZRANGEBYSCORE', waitingKey, minRating, maxRating, 'LIMIT', 0, 100)

if #candidates < 2 then
  return nil
end

-- Try to find a pair within maxDiff
for i = 1, #candidates do
  local userId1 = candidates[i]
  local rating1 = tonumber(redis.call('ZSCORE', waitingKey, userId1))

  -- Find opponent within window
  local minOpp = rating1 - maxDiff
  local maxOpp = rating1 + maxDiff

  local opponents = redis.call('ZRANGEBYSCORE', waitingKey, minOpp, maxOpp, 'LIMIT', 0, 50)

  for j = 1, #opponents do
    local userId2 = opponents[j]

    -- Don't match with self
    if userId2 ~= userId1 then
      local rating2 = redis.call('ZSCORE', waitingKey, userId2)

      -- Remove both from waiting
      redis.call('ZREM', waitingKey, userId1, userId2)

      -- Get player info from hashes
      local player1Data = redis.call('HGETALL', playersPrefix .. userId1)
      local player2Data = redis.call('HGETALL', playersPrefix .. userId2)

      -- Clean up player hashes
      redis.call('DEL', playersPrefix .. userId1)
      redis.call('DEL', playersPrefix .. userId2)

      -- Parse player data
      local p1 = {}
      for k = 1, #player1Data, 2 do
        p1[player1Data[k]] = player1Data[k+1]
      end
      local p2 = {}
      for k = 1, #player2Data, 2 do
        p2[player2Data[k]] = player2Data[k+1]
      end

      return {userId1, userId2, tostring(rating1), tostring(rating2),
              p1.username or "", p2.username or ""}
    end
  end
end

-- No match found - put candidates back (they were just read, not removed)
return nil