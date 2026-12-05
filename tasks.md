# TASKS.md — Phase-by-Phase Execution Plan

Execute phases sequentially. Do not start Phase `N+1` until Phase `N` passes its **Done when** check.

- [ ] **Phase 0 — Setup & Tooling**
  - Create `package.json`, `tsconfig.json` (strict), `.eslintrc`, `.prettierrc`, `docker-compose.yml` (Postgres + Redis), `.env.example`, `src/config/env.ts` (`loadEnv()`), `src/lib/logger.ts` (`createLogger()`), `src/main.ts` (boot + `SIGTERM` graceful shutdown).
  - **Done when:** `GET /health` returns `200` and `Ctrl+C` shuts down HTTP, WS, DB, and Redis cleanly.

- [ ] **Phase 1 — Chess Domain Core (Pure, No I/O)**
  - Create `src/domain/{game,result,types}.ts`, `test/unit/game.test.ts`.
  - Build `Game.{create, applyMove, resign, offerDraw, acceptDraw, declineDraw, checkTerminalState, toSnapshot, fromSnapshot, toPublicView}` and `GameResult`.
  - **Done when:** 30+ unit tests pass (illegal moves, wrong turn, duplicate `ply`, all terminal states).

- [ ] **Phase 2 — Database Schema & Repos**
  - Create `src/db/{schema,client}.ts`, `src/db/migrations/`, `src/db/repos/{userRepo,gameRepo,ratingRepo}.ts`.
  - Build tables (`users`, `games`, `moves`, `ratings`, `rating_history`), indexes, and transactional `insertFinishedGame` + keyset `listByUser`.
  - **Done when:** Integration tests insert and read a finished game against a real Postgres container.

- [ ] **Phase 3 — Authentication**
  - Create `src/services/authService.ts`, `src/http/routes/auth.ts`, `src/http/plugins/authPlugin.ts`, `src/lib/crypto.ts`.
  - Build `registerUser` (Argon2id), `loginUser`, `createGuest`, `refreshAccessToken` (rotation), `verifyAccessToken`, `requireAuth`, `logout`.
  - **Done when:** Protected route rejects missing/expired tokens; refresh rotation works; replaying an old refresh token fails.

- [ ] **Phase 4 — REST API**
  - Create `src/http/server.ts`, `src/http/routes/{users,games,leaderboard}.ts`, `src/http/schemas.ts`, `src/lib/errors.ts`.
  - Build `registerRoutes`, `errorHandler`, `paginate`, and all REST endpoints in `@PROTOCOL.md`.
  - **Done when:** Every route has Zod validation and passes integration tests.

- [ ] **Phase 5 — WebSocket Gateway & Protocol**
  - Create `src/ws/{gateway,connection,protocol,connectionRegistry}.ts`, `src/ws/handlers/`.
  - Build `handleUpgrade`, `Connection`, `parseMessage`, `dispatch`, `startHeartbeat` (20s), `ConnectionRegistry`, `broadcastToGame`.
  - **Done when:** Script connects, authenticates, sends garbage safely without crashing server, and is disconnected on missed pings.

- [ ] **Phase 6 — Game Lifecycle & Move Handling**
  - Create `src/services/{gameService,gameRegistry,gameActor}.ts`, `src/redis/keys.ts`.
  - Build `GameActor.enqueue`, `gameService.{createGame, handleMove, handleResign, handleDrawOffer, handleDrawAccept, endGame}`, `saveHotState`, `loadHotState`.
  - **Done when:** Two scripted clients play Scholar's mate end to end; concurrent double-move produces exactly one applied move.

- [ ] **Phase 7 — Server-Side Clocks**
  - Create `src/domain/clock.ts`, `src/workers/timeoutWorker.ts`.
  - Build `Clock.{start, switchTurn, remaining, flagDeadline}`, `scheduleTimeout`, `timeoutWorker.poll` (250ms), `handleTimeout` (re-checks inside actor).
  - **Done when:** Idle player loses on time within ~300ms of expiry; move arriving just before expiry is accepted.

- [ ] **Phase 8 — Matchmaking**
  - Create `src/services/matchmakingService.ts`, `src/redis/lua/matchPair.lua`, `src/workers/matchmakerWorker.ts`.
  - Build `joinQueue`, `leaveQueue`, `findMatch`, `widenWindow`, `matchPair.lua`, `assignColors`, `matchmakerWorker.tick` (500ms), `notifyMatched`.
  - **Done when:** 100 simulated users queue concurrently and each appears in exactly one game.

- [ ] **Phase 9 — Reconnection, Disconnects & Abandonment**
  - Create `src/services/presenceService.ts`, `src/ws/handlers/gameJoin.ts`.
  - Build `markDisconnected` (30s grace), `markReconnected`, `resumeGame`, `handleAbandonment`, `notifyOpponentStatus`, single active socket per user per game.
  - **Done when:** Killing a client mid-game and reconnecting within grace resumes with accurate board & clock; staying away loses the game.

- [ ] **Phase 10 — Ratings (Glicko-2)**
  - Create `src/domain/rating.ts`, `src/services/ratingService.ts`, `test/unit/rating.test.ts`.
  - Build `glicko2Update`, `applyRatingChange` (single tx + unique constraint idempotency), `getBucket`.
  - **Done when:** Unit tests match published Glicko-2 worked example; double-processing a game is a no-op.

- [ ] **Phase 11 — Horizontal Scaling**
  - Create `src/redis/pubsub.ts`, `src/services/gameOwnership.ts`, `docker-compose.scale.yml` (Nginx).
  - Build `claimGameOwnership`, `renewOwnership`, `routeCommand`, `publishToGame`/`subscribeToGame`, `recoverOrphanedGames`.
  - **Done when:** Two players on different instances finish a game; killing the owner mid-game triggers takeover within seconds.

- [ ] **Phase 12 — Security, Rate Limiting & Observability**
  - Create `src/lib/rateLimiter.ts`, `src/http/plugins/metrics.ts`, `src/lib/audit.ts`.
  - Build `tokenBucket`, `limitLogin`, WS origin check, Prometheus metrics, structured logs, anti-abuse flags.
  - **Done when:** Flood script is throttled/disconnected and `/metrics` reports live values.

- [ ] **Phase 13 — Load Testing & Optimization**
  - Create `test/load/ws-game.js`, `test/load/results.md`, `scripts/seed.ts`.
  - Measure p99 latency, sustained moves/sec, memory/game, Postgres write throughput, Redis restart behavior; profile and log before/after pairs.

- [ ] **Phase 14 — CI/CD & Deployment**
  - Create multi-stage non-root `Dockerfile`, `.github/workflows/{ci,deploy}.yml`.
  - Add auto-migrations on deploy, readiness/liveness + connection draining, deploy with Docker, seed demo bot.
