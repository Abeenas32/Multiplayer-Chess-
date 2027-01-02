/**
 * Centralized Redis key builders.
 * All keys follow the pattern defined in ARCH.md.
 */

export const RedisKeys = {
  /** game:state:{gameId} - Hot snapshot of Game + Clock (String JSON, TTL) */
  gameState: (gameId: string) => `game:state:${gameId}`,

  /** game:clock:{gameId} - Portable clock state (String JSON, TTL) for takeover */
  gameClock: (gameId: string) => `game:clock:${gameId}`,

  /** game:owner:{gameId} - Instance ownership lock (String, TTL) */
  gameOwner: (gameId: string) => `game:owner:${gameId}`,

  /** game:cmd:{gameId} - Pub/Sub channel for forwarding commands to owner instance */
  gameCmd: (gameId: string) => `game:cmd:${gameId}`,

  /** game:events:{gameId} - Pub/Sub channel for broadcasting game events to all instances */
  gameEvents: (gameId: string) => `game:events:${gameId}`,

  /** game:control - Pub/Sub channel for control messages (recovery, shutdown) */
  gameControl: () => "game:control",

  /** game:cmd:{gameId}:reply:{commandId} - Pub/Sub channel for command responses */
  gameCmdReply: (gameId: string, commandId: string) => `game:cmd:${gameId}:reply:${commandId}`,

  /** timeouts - Sorted set: member = gameId, score = flagDeadlineMs */
  timeouts: () => "timeouts",

  /** queue:{timeControl} - Sorted set for matchmaking: member = userId, score = rating */
  queue: (timeControl: string) => `queue:${timeControl}`,

  /** refresh:{tokenHash} - Hashed refresh token for rotation/revocation (String, TTL) */
  refreshToken: (tokenHash: string) => `refresh:${tokenHash}`,

  /** user:refresh:{userId} - Set of refresh token keys for a user (for bulk revocation) */
  userRefreshTokens: (userId: string) => `user:refresh:${userId}`,

  /** ratelimit:{key} - Token bucket counters for HTTP & login brute-force */
  rateLimit: (key: string) => `ratelimit:${key}`,

  /** presence:{userId}:{gameId} - Track connection status for disconnect grace period */
  presence: (userId: string, gameId: string) => `presence:${userId}:${gameId}`,

  /** online:{userId} - Instance holding the user's socket (String, TTL) */
  online: (userId: string) => `online:${userId}`,

  /** room:{code} - Private room (String JSON, TTL) */
  room: (code: string) => `room:${code}`,

  /** room:{code}:claim - Who took the seat, or "cancelled". Set once with NX (String, TTL) */
  roomClaim: (code: string) => `room:${code}:claim`,

  /** leaderboard:{bucket} - Top players, as sent to clients (String JSON, 30 s TTL) */
  leaderboard: (bucket: string) => `leaderboard:${bucket}`,

  /** game:of:{userId} - The live game a user plays in (String, TTL) */
  gameOf: (userId: string) => `game:of:${userId}`,

  /** room:of:{userId} - Code of the room a user hosts (String, TTL) */
  roomOf: (userId: string) => `room:of:${userId}`,

  /** game:players:{gameId} - Set of userIds in a game (for broadcast routing) */
  gamePlayers: (gameId: string) => `game:players:${gameId}`,
} as const;

/** TTL for hot game state (24 hours - covers max game duration + buffer) */
export const GAME_STATE_TTL_SECONDS = 24 * 60 * 60;

/** TTL for ownership lock (30 seconds - must be renewed) */
export const OWNERSHIP_TTL_SECONDS = 30;

/** TTL for presence tracking (35 seconds - slightly longer than grace period) */
export const PRESENCE_TTL_SECONDS = 35;

/** Default time control buckets for matchmaking queues */
export const TIME_CONTROL_BUCKETS = ["bullet", "blitz", "rapid"] as const;
export type TimeControlBucket = (typeof TIME_CONTROL_BUCKETS)[number];