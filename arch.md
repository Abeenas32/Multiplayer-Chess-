# ARCH.md — System Architecture & Data Model

## 1. Repository Layout

```text
chess-backend/
├── src/
│   ├── config/env.ts                  # Zod-validated env loader
│   ├── domain/                        # PURE (zero I/O)
│   │   ├── game.ts                    # Game class wrapping chess.js
│   │   ├── clock.ts                   # Timestamp-derived Clock
│   │   ├── rating.ts                  # Glicko-2 pure calculation
│   │   ├── result.ts                  # GameResult types & reasons
│   │   └── types.ts
│   ├── db/
│   │   ├── schema.ts                  # Drizzle tables & indexes
│   │   ├── client.ts                  # pg pool + Drizzle instance
│   │   ├── migrations/
│   │   └── repos/{userRepo,gameRepo,ratingRepo}.ts
│   ├── redis/
│   │   ├── client.ts                  # ioredis client(s)
│   │   ├── keys.ts                    # Centralized key builders
│   │   ├── pubsub.ts                  # Cross-instance routing & fan-out
│   │   └── lua/matchPair.lua          # Atomic matchmaking pop
│   ├── http/
│   │   ├── server.ts                  # Express setup + errorHandler
│   │   ├── schemas.ts                 # Zod request/response schemas
│   │   ├── middleware/{authMiddleware,metricsMiddleware}.ts
│   │   └── routes/{auth,users,games,leaderboard}.ts
│   ├── ws/
│   │   ├── gateway.ts                 # handleUpgrade + startHeartbeat (20s)
│   │   ├── protocol.ts                # Zod discriminated union
│   │   ├── connection.ts              # Connection class + rate limiter + backpressure
│   │   ├── connectionRegistry.ts      # userId -> Connection mapping
│   │   └── handlers/                  # One handler file per message type
│   ├── services/
│   │   ├── authService.ts
│   │   ├── gameService.ts
│   │   ├── gameRegistry.ts            # In-memory active games
│   │   ├── gameActor.ts               # Sequential per-game command queue
│   │   ├── gameOwnership.ts           # Redis TTL ownership lock + orphan recovery
│   │   ├── matchmakingService.ts
│   │   ├── presenceService.ts         # Disconnect grace timers + abandonment
│   │   └── ratingService.ts           # Transactional rating updates
│   ├── workers/
│   │   ├── timeoutWorker.ts           # 250ms Redis sorted-set poller
│   │   ├── matchmakerWorker.ts        # 500ms queue matcher
│   │   └── persistenceWorker.ts       # End-of-game Postgres persistence
│   ├── lib/{logger,errors,crypto,rateLimiter,audit,ids,time}.ts
│   └── main.ts                        # Boot + graceful SIGTERM shutdown
├── test/{unit,integration,load}/
├── scripts/seed.ts
├── docker-compose.yml
├── docker-compose.scale.yml           # Multi-instance + Nginx
└── Dockerfile
```

## 2. Multi-Instance Topology

```mermaid
flowchart LR
    C1["Client A"] --> LB["Nginx (WS Upgrade)"]
    C2["Client B"] --> LB
    LB --> A["Instance A (Game Owner)"]
    LB --> B["Instance B"]

    A -->|1. Enqueue| ACT["GameActor"]
    ACT -->|2. Validate & Apply| DOM["Game + Clock"]
    A -->|3. Save snapshot + arm timeout| R[("Redis")]
    B -->|Forward command if non-owner| R
    R -->|Pub/Sub broadcast| B
    A -->|4. End-of-game single tx| PG[("PostgreSQL")]
```

## 3. PostgreSQL Schema (`src/db/schema.ts`)

- **`users`**: `id`, `username` (unique), `password_hash` (nullable for guests), `created_at`
- **`games`**: `id`, `white_id`, `black_id`, `time_control`, `rated`, `status`, `result`, `result_reason`, `pgn`, `final_fen`, `started_at`, `ended_at`
  - Indexes: `(white_id, ended_at DESC)`, `(black_id, ended_at DESC)`
- **`friendships`**: `user_a`, `user_b`, `requested_by`, `accepted_at` (null while a request) — **PK `(user_a, user_b)`**, ids sorted so a pair has one row
- **`moves`**: `game_id`, `ply`, `san`, `uci`, `time_spent_ms`, `created_at` — **PK `(game_id, ply)`**
- **`ratings`**: `user_id`, `time_control_bucket`, `rating`, `deviation`, `volatility`, `games_played`
  - Index: `(time_control_bucket, rating DESC)`
- **`rating_history`**: `user_id`, `game_id`, `before`, `after`
  - **Unique constraint:** `(game_id, user_id)` (idempotency guard so a game can never be rated twice)

## 4. Redis Keyspace (`src/redis/keys.ts`)

| Key Pattern | Type | Purpose |
| --- | --- | --- |
| `game:state:{gameId}` | String (JSON, TTL) | Hot snapshot of `Game` + `Clock` |
| `game:owner:{gameId}` | String (TTL) | Instance ownership lock (`claimGameOwnership` / `renewOwnership`) |
| `game:cmd:{gameId}` | Pub/Sub or Stream | Forward commands from non-owner instances to owner |
| `game:events:{gameId}` | Pub/Sub | Broadcast game events to all connected instances |
| `timeouts` | Sorted Set | `member = gameId`, `score = flagDeadlineMs` |
| `queue:{timeControl}` | Sorted Set | `member = userId`, `score = rating` |
| `online:{userId}` | String (60s TTL) | Instance holding the user's socket; missing means offline |
| `room:{code}` | String (JSON, 30 min TTL) | Private room; its game is unrated |
| `room:{code}:claim` | String (TTL, `NX`) | Who took the seat, or `cancelled`; decides races |
| `leaderboard:{bucket}` | String (JSON, 30 s TTL) | The leaderboard as sent to clients |
| `game:of:{userId}` | String (TTL) | The game a user last started; rooms are refused while it is live |
| `room:of:{userId}` | String (TTL) | The room a user hosts |
| `refresh:{tokenHash}` | String (TTL) | Hashed refresh token for rotation/revocation |
| `ratelimit:{key}` | String / Hash | Token bucket counters for HTTP & login brute-force |

## 5. Mandatory Edge Cases to Handle
1. Both players flag at nearly the same moment (actor processes sequentially; re-check clock inside actor).
2. Move arrives at the exact same instant as a resignation (first command in actor queue wins).
3. Draw offered while a move is in flight.
4. Player opens the same game in two tabs (new socket replaces old socket).
5. Client reconnects after the game has already ended.
6. Server restarts mid-game (`recoverOrphanedGames` rebuilds from Redis snapshots and re-arms timeouts).
7. Clock jumps backwards (always use monotonic time for elapsed durations; wall-clock only for timestamps).
8. Promotion move submitted without a promotion piece.
9. Client sends a move for a game it is not participating in.
