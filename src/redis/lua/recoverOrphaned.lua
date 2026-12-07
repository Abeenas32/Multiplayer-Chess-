-- Find games with expired ownership locks (for recovery)
-- This is a helper - actual SCAN is done in application code
-- KEYS[1] = game:owner:* (pattern not directly usable, we scan in app)
-- Returns: placeholder - app does the scanning

return { "SCAN in application code using redis.scan() with MATCH game:owner:*" }