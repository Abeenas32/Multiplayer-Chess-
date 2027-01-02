# Chess Backend

A real-time, multiplayer chess server written in TypeScript (Node 22). The server is the only source of truth: it checks every move, keeps the clocks, pairs players, rates games with Glicko-2 and can run as several instances behind Nginx.

There is no frontend. Clients talk to it over a REST API and a WebSocket.

- **REST** (Express) for sign-up, login, profiles, game history, PGN export and the leaderboard
- **WebSocket** (`ws`, at `/ws`) for matchmaking and live play
- **PostgreSQL** (Drizzle ORM) for finished games, moves, users and ratings
- **Redis** (ioredis and Lua scripts) for live game state, the matchmaking queues, timeouts, pub/sub between instances, rate limits and refresh tokens
- **chess.js** for the rules of chess

---

## Contents

1. [How it works](#how-it-works)
2. [Architecture](#architecture)
3. [Getting started](#getting-started)
4. [Using the API](#using-the-api)
5. [WebSocket protocol](#websocket-protocol)
6. [Tests](#tests)
7. [Benchmarks](#benchmarks)
8. [Scaling to several instances](#scaling-to-several-instances)
9. [Security and observability](#security-and-observability)
10. [Deployment and CI](#deployment-and-ci)
11. [Project layout](#project-layout)

---

## How it works

### A game from start to finish

```text
1. Client logs in            POST /auth/login           -> accessToken, refreshToken
2. Client opens socket       ws://host/ws  (token checked during the upgrade)
3. Client joins a queue      { type: "queue.join", timeControl: "blitz" }
4. Matchmaker (every 500ms)  pairs two players by rating -> both get "queue.matched"
5. Both join the game        { type: "game.join", gameId }  -> full "game.state"
6. Players move              { type: "game.move", gameId, move: "e2e4", ply: 0 }
                             -> everyone in the game gets a small "game.move" delta
7. Game ends                 checkmate / resign / draw / timeout / abandonment
                             -> "game.end", then one Postgres transaction
                                writes the game, its moves and the rating changes
```

### Rules the design never breaks

| Rule | What it means in the code |
|---|---|
| **The server decides** | Clients send only what they want to do (`{ gameId, move, ply }`). They never send a board or a clock value. |
| **One writer per game** | Every change to a game (move, resign, draw, timeout, abandonment) goes through that game's `GameActor` queue, one at a time. Two commands can never race. |
| **Ply numbers make retries safe** | Each move carries the ply it expects. A repeated or out-of-date ply is rejected and nothing changes. |
| **The server keeps time** | Clocks are worked out from monotonic timestamps when needed. There is no timer per game; one worker checks a Redis sorted set of deadlines every 250ms. |
| **Live games in Redis, finished games in Postgres** | Live games are kept in memory and in Redis (with a TTL). Postgres is written once, when the game ends, in a single transaction. |
| **The domain layer does no I/O** | `src/domain/` (game, clock, rating, result) never touches the database, Redis, the network or files, so it is easy to unit test. |

### Time controls

| Bucket | Clock | Initial match window (rating ±) | Widened window |
|---|---|---|---|
| `bullet` | 1 min + 0s | 100 | 400 |
| `blitz` | 3 min + 2s | 150 | 500 |
| `rapid` | 10 min + 5s | 200 | 600 |

The match window starts narrow and widens the longer a player waits.

### Disconnects and abandonment

If a player's socket drops, the opponent receives `opponent.status: "disconnected"` and a **30 second grace period** starts. If the player reconnects and sends `game.join` in time, they get the full board and the current clocks back. If not, they lose by abandonment. Opening the same game in a second tab replaces the old socket.

### Ratings

Ratings use Glicko-2 and are kept separately for each bucket. New players start at 1500, deviation 350, volatility 0.06. A game is rated inside the same transaction that saves it. The `rating_history` rows are written first, and are unique per game and player, so saving the same game again changes no ratings. If Postgres is down when a game ends, the game stays in Redis and is tried again until it is saved, for up to 24 hours. Games started from a room are unrated.

### Rooms and friends

A **room** is a private, unrated game between two people. The host picks a time control and shares a link (`/room/K7QM2P`) or the 6-character code. Guests can host and join. A room works once and closes after 30 minutes. If two people join at the same moment, a single Redis `SET NX` decides who gets the seat. You can't open or join a room, or search for an opponent, while you are in a live game.

**Friends** need a registered account. Send a request by username, or from a player's profile or the end of a game. Friends see when each other are online, and can invite each other straight into a room. "Online" means having the site open: every signed-in page keeps a background socket, which the server refuses if you are already connected elsewhere, so an idle tab never interrupts a live game.

---

## Architecture

```mermaid
flowchart LR
    C1["Client A"] --> LB["Nginx (WS upgrade)"]
    C2["Client B"] --> LB
    LB --> A["Instance A (owns the game)"]
    LB --> B["Instance B"]

    A -->|1. queue command| ACT["GameActor"]
    ACT -->|2. check and apply| DOM["Game + Clock (pure)"]
    A -->|3. save snapshot, set timeout| R[("Redis")]
    B -->|forward command to owner| R
    R -->|pub/sub events| B
    A -->|4. one transaction at game end| PG[("PostgreSQL")]
```

### Layers

```text
 HTTP (Express)          WebSocket gateway (ws)
      │                         │
      ▼                         ▼
 routes + Zod checks     protocol.ts (Zod union) ─► handlers/*
      │                         │
      └──────────┬──────────────┘
                 ▼
           services/              gameService, gameActor, matchmaking,
                 │                presence, rating, auth, ownership
                 ▼
           domain/  (pure)        Game (wraps chess.js), Clock, Glicko-2, results
                 │
      ┌──────────┴──────────┐
      ▼                     ▼
   redis/                 db/
   keys, pub/sub,         Drizzle schema, repos,
   Lua scripts            migrations
```

### Background workers

| Worker | Interval | Job |
|---|---|---|
| `timeoutWorker` | 250ms | Takes due deadlines from the `timeouts` sorted set and ends the game on time. The flag is checked again inside the actor, so a move that arrives just in time still counts. |
| `matchmakerWorker` | 500ms | Pairs queued players with `matchPair.lua`, which removes both from the queue in one atomic step. |
| `abandonmentWorker` | 5s | Ends games where a player has stayed away longer than the 30s grace period. |
| Orphan recovery | 10s and at boot | Takes over games whose owner instance has died. |

### Data model

**PostgreSQL** (`src/db/schema.ts`)

| Table | Key columns |
|---|---|
| `users` | `id`, `username` (unique), `password_hash` (null for guests) |
| `games` | players, `time_control`, `status`, `result`, `result_reason`, `pgn`, `final_fen`, `started_at`, `ended_at`. Indexed on `(white_id, ended_at DESC)` and `(black_id, ended_at DESC)` |
| `moves` | PK `(game_id, ply)`, `san`, `uci`, `time_spent_ms` |
| `ratings` | per user per bucket: `rating`, `deviation`, `volatility`, `games_played` |
| `rating_history` | before and after each game. Unique on `(game_id, user_id)` |

**Redis** (`src/redis/keys.ts`)

| Key | Type | Purpose |
|---|---|---|
| `game:state:{gameId}` | string (TTL) | Snapshot of a live game and its clock |
| `game:owner:{gameId}` | string (TTL) | Which instance owns the game |
| `game:cmd:{gameId}` | pub/sub | Commands forwarded to the owner |
| `game:events:{gameId}` | pub/sub | Game events sent to every instance |
| `timeouts` | sorted set | `gameId` scored by flag deadline |
| `queue:{timeControl}` | sorted set | `userId` scored by rating |
| `refresh:{tokenHash}` | string (TTL) | Hashed refresh tokens |
| `ratelimit:{key}` | hash | Token-bucket counters |

Lua scripts in `src/redis/lua/`: `matchPair`, `claimOwnership`, `renewOwnership`, `releaseOwnership`, `recoverOrphaned`, `rotateRefresh`, `rateLimit`.

### Edge cases that are handled

1. Both players flag at almost the same moment: the actor runs one command at a time and checks the clock again.
2. A move and a resignation arrive together: whichever reaches the actor queue first wins.
3. A draw is offered while a move is still being processed.
4. The same game is open in two tabs: the new socket replaces the old one.
5. A client reconnects after the game has ended: it gets the final state.
6. The server restarts mid-game: games are rebuilt from the Redis snapshots and their timeouts are set again.
7. The system clock jumps backwards: elapsed time always comes from monotonic time.
8. A promotion is sent without saying which piece: it is rejected.
9. A client sends a move for a game they are not playing in: it is rejected.

More detail is in [arch.md](arch.md) and [protocol.md](protocol.md).

---

## Getting started

### Requirements

- Node.js 22 or newer
- Docker (for Postgres 16 and Redis 7)

### 1. Install

```powershell
npm install
```

### 2. Configure

```powershell
Copy-Item .env.example .env
```

| Variable | Required | Default | Notes |
|---|---|---|---|
| `DATABASE_URL` | yes | | e.g. `postgres://chess:chess@localhost:5432/chess` |
| `REDIS_URL` | yes | | e.g. `redis://localhost:6379` |
| `JWT_PRIVATE_KEY` | yes | | RSA private key, PEM (PKCS#8). Tokens are signed with **RS256** |
| `JWT_PUBLIC_KEY` | yes | | The matching RSA public key, PEM |
| `PORT` / `HOST` | no | `3000` / `0.0.0.0` | |
| `NODE_ENV` | no | `development` | `development`, `test` or `production` |
| `LOG_LEVEL` | no | `info` | pino level, or `silent` |
| `ALLOWED_ORIGINS` | no | | Comma-separated allowlist for CORS and WebSocket origins |
| `METRICS_TOKEN` | no | | Lets `/metrics` be read in production. At least 16 characters |
| `INSTANCE_ID` | no | `standalone-<pid>` | Name of this instance when running several |

To create a key pair (the keys go in `.env` on one line, with newlines written as `\n`):

```powershell
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out private.pem
```

```powershell
openssl rsa -in private.pem -pubout -out public.pem
```

### 3. Start Postgres and Redis

```powershell
docker compose up -d postgres redis
```

### 4. Create the tables

```powershell
npm run db:migrate
```

### 5. Run the server

```powershell
npm run dev
```

Check that it is up:

```powershell
curl http://localhost:3000/health
```

Press `Ctrl+C` to stop it. Shutdown is graceful: it stops taking connections, stops the workers, tells the other instances to take over its games, closes the sockets, then closes Redis and Postgres. If that takes more than 30 seconds the process exits anyway.

### 6. Run the web client

The browser app is a separate package in [`web/`](web/README.md):

```bash
cd web
npm install
npm run dev
```

### Optional: demo data and a bot

```powershell
npx tsx scripts/seed.ts
```

```powershell
npx tsx scripts/seed.ts --bot
```

The first command creates the users `demo1`, `demo2`, `demo3` and `chessbot`. With `--bot`, a bot also joins the queues and plays random legal moves, so you can play a game alone.

### npm scripts

| Script | What it does |
|---|---|
| `npm run dev` | Run from source with `tsx` |
| `npm run build` | Compile to `dist/` and copy the Lua scripts |
| `npm start` | Run the compiled server |
| `npm run typecheck` | `tsc --noEmit` (strict mode) |
| `npm run lint` | ESLint |
| `npm test` | Vitest, unit and integration tests |
| `npm run format` | Prettier |
| `npm run db:generate` / `db:migrate` / `db:push` / `db:studio` | Drizzle Kit |

---

## Using the API

Every body, path parameter and query is checked with Zod. Errors come back as consistent JSON. Protected routes need `Authorization: Bearer <accessToken>`.

| Method | Path | Auth | Description |
|---|---|---|---|
| `POST` | `/auth/register` | | `{ username, password }`. The password is hashed with Argon2id |
| `POST` | `/auth/login` | | `{ username, password }` → `{ accessToken, refreshToken }` |
| `POST` | `/auth/guest` | | Creates a guest user with a random name |
| `POST` | `/auth/refresh` | | `{ refreshToken }` → a new pair. The old refresh token stops working |
| `POST` | `/auth/logout` | ✔ | Revokes the refresh token |
| `GET` | `/users/:id` | | Profile and ratings |
| `GET` | `/users/:id/games?cursor=` | | Finished games, newest first, paged with a cursor (`ended_at < cursor`, no `OFFSET`). Has `moveCount`, not the moves |
| `GET` | `/games/:id` | | A finished game and its moves |
| `GET` | `/games/:id/pgn` | | The game as PGN |
| `GET` | `/leaderboard?bucket=blitz` | | Top players for `bullet`, `blitz` or `rapid`, cached for 30 seconds |
| `GET` | `/friends` | ✔ | Friends (with `online`), and requests in both directions |
| `POST` | `/friends/requests` | ✔ | `{ username }` or `{ userId }`. Accepts if they already asked you |
| `POST` | `/friends/:id/accept` | ✔ | Accept a request |
| `DELETE` | `/friends/:id` | ✔ | Decline, cancel or remove |
| `POST` | `/rooms` | ✔ | `{ timeControl, friendId? }`. With `friendId`, invites that friend |
| `GET` | `/rooms/:code` | ✔ | The room, and its `gameId` once started |
| `POST` | `/rooms/:code/join` | ✔ | Take the seat → `{ gameId }` |
| `POST` | `/rooms/:code/decline` | ✔ | Turn down an invite |
| `DELETE` | `/rooms/:code` | ✔ | The host closes the room |
| `GET` | `/health` | | Liveness |
| `GET` | `/ready` | | Readiness (checks Postgres and Redis) |
| `GET` | `/metrics` | token | Prometheus metrics. In production, off unless `METRICS_TOKEN` is set |

### Example

```bash
# Register and log in
curl -X POST localhost:3000/auth/register -H "Content-Type: application/json" \
     -d '{"username":"alice","password":"correct-horse-battery"}'

curl -X POST localhost:3000/auth/login -H "Content-Type: application/json" \
     -d '{"username":"alice","password":"correct-horse-battery"}'
# -> { "accessToken": "...", "refreshToken": "..." }

# Leaderboard
curl "localhost:3000/leaderboard?bucket=blitz"
```

A Postman collection with every route is in [Chess_API.postman_collection.json](Chess_API.postman_collection.json). [test-manual.sh](test-manual.sh) runs the whole flow from a shell (`BASE_URL` and `WS_URL` can be overridden).

---

## WebSocket protocol

Connect to `ws://<host>/ws`. The access token is checked during the HTTP upgrade, and the origin is checked against `ALLOWED_ORIGINS`. Messages are JSON and are checked against a Zod discriminated union. Bad input gets an `error` message back; it never crashes the server.

### Client → server

| `type` | Fields |
|---|---|
| `auth` | `token` |
| `queue.join` | `timeControl`: `"bullet" \| "blitz" \| "rapid"` |
| `queue.leave` | |
| `game.join` | `gameId` (uuid) |
| `game.move` | `gameId`, `move` (UCI such as `e2e4` or `e7e8q`, or SAN), `ply` (the ply you expect) |
| `game.resign` | `gameId` |
| `game.draw.offer` / `game.draw.accept` / `game.draw.decline` | `gameId` |
| `ping` | `ts?` |

### Server → client

| `type` | Sent when | Fields |
|---|---|---|
| `auth.ok` | Authenticated | `userId`, `username` |
| `queue.matched` | A match is found | `gameId`, `color`, `opponent { id, username, rating }`, `timeControl { initialMs, incrementMs }` |
| `game.state` | On `game.join` or reconnect | Full state: players, `fen`, `ply`, `turn`, `status`, `result`, `moves`, `drawOffer`, `legalMoves`, `clocks`, `startedAt` |
| `game.move` | After every move | Only the change: `ply`, `uci`, `san`, `clocks` |
| `game.clock` | Defined in the protocol but not sent yet. Clients get the clocks in every `game.move` and `game.state` | `whiteMs`, `blackMs` |
| `game.end` | Game over | `result { result, reason, winner }`, `clocks` |
| `game.draw.offered` | Opponent offers a draw | `by` |
| `opponent.status` | Opponent drops or comes back | `"connected" \| "disconnected"` |
| `friends.changed` | Friends, requests or online status changed | `notice?` |
| `room.invite` | A friend invites you | `code`, `from`, `timeControl` |
| `room.declined` | Your invite was turned down | `code`, `username` |
| `error` | Something was rejected | `code`, `message` |
| `pong` | Reply to `ping` | `ts?` |

Possible results are `1-0`, `0-1` and `1/2-1/2`. Possible reasons are `checkmate`, `resignation`, `timeout`, `abandonment`, `agreement`, `stalemate`, `insufficient_material`, `threefold_repetition` and `fifty_move`.

### Connection limits

- No `permessage-deflate`. Messages are at most 16 KB.
- The server pings every 20s. A socket that misses a pong is terminated.
- If a socket's send buffer grows too large, that slow client is disconnected.
- Each message type has its own token-bucket limit, for example `game.move` 60/min, `queue.join` 5/min and `ping` 30/min.
- Each broadcast is turned into JSON once, and that same string goes to every recipient.

---

## Tests

The tests use **Vitest**. HTTP tests use **supertest**. All files run in one fork (`vitest.config.ts`) because the integration tests share a database.

```powershell
npm test
```

```powershell
npx vitest run test/unit
```

```powershell
npx vitest run test/unit/game.test.ts
```

```powershell
npx vitest
```

The last command runs Vitest in watch mode.

**Unit tests** need nothing running. **Integration tests** need Postgres and Redis. They use `TEST_DATABASE_URL` (default `postgres://chess:chess@localhost:5432/chess_test`) and `TEST_REDIS_URL` (default `redis://localhost:6379`). Create the `chess_test` database first:

```powershell
docker compose exec postgres createdb -U chess chess_test
```

### What the tests cover

| File | Tests | What it checks |
|---|---:|---|
| `test/unit/game.test.ts` | 64 | Creating games; legal and illegal moves; moving out of turn; repeated and stale ply; promotion without a piece; checkmate, stalemate, insufficient material, threefold repetition and the fifty-move rule; resigning; offering, accepting and declining draws; saving and restoring snapshots; the public view; `flag`, `abandon` and PGN export |
| `test/unit/clock.test.ts` | 19 | Starting the clock, switching turns, time remaining, flag deadline, increments, saving and restoring |
| `test/unit/rating.test.ts` | 19 | Picking the bucket, Glicko-2 updates, the `Rating` class, and the worked example from Glickman's Glicko-2 paper |
| `test/unit/crypto.test.ts` | 9 | Argon2id hashing and checking, signing and verifying RS256 tokens, refresh-token hashing |
| `test/unit/env.test.ts` | 9 | Environment checks, defaults and the errors for bad values |
| `test/unit/logger.test.ts` | 4 | Logger setup and levels |
| `test/unit/health.test.ts` | 3 | `GET /health` when the service is up and when it is down |
| `test/integration/games.test.ts` | 8 | `GET /games/:id` and `GET /games/:id/pgn` against real Postgres |
| `test/integration/users.test.ts` | 9 | Profiles and cursor-paged game history |
| `test/integration/leaderboard.test.ts` | 8 | Leaderboard for each bucket, its cache, and bad input |
| `test/integration/social.test.ts` | 20 | Friend requests (including crossed ones), online status, room races, invites, unrated games, saving again after a database failure |
| `test/integration/takeover.test.ts` | 3 | Several instances sharing games |
| `test/integration/clientIp.test.ts` | 1 | Login limits per visitor behind a proxy |
| `test/unit/connection.test.ts` | 1 | Telling a replaced socket why it closes |
| `test/integration/finishGame.test.ts` | 4 | Game and ratings saved together, rated once, games finishing at the same moment |
| `test/unit/metrics.test.ts` | 2 | Who can read `/metrics` |
| `test/integration/database.test.ts` | 2 | Time limits on slow queries and a full connection pool |
| `test/integration/auth.test.ts` | 8 | Accounts, guests, sign-in limits, refresh tokens that work once, signing out |
| `test/integration/server.test.ts` | 11 | The whole server over real WebSockets: who may connect, junk and floods, a full game, cheating attempts, draws, the clock, coming back |
| **Total** | **204** | |

Before every commit, run:

```powershell
npm run typecheck
```

```powershell
npm run lint
```

```powershell
npm test
```

CI runs the same three commands, plus a build check, on every push and pull request to `main`.

---

## Benchmarks

> **No load test has been run yet.** Single-request times for three pages are in [`test/load/results.md`](test/load/results.md): a page of game history went from 22 queries and 178 KB to 2 queries and 15 KB. The project rule is that no performance or scale figure goes in this README until it has been measured and written to `test/load/results.md`. The table below lists what will be measured. Each cell stays empty until there is a real result.

| Metric | How it will be measured | Result |
|---|---|---|
| p50 / p99 move latency (client sends a move → both players get it) | k6 WebSocket script `test/load/ws-game.js` | not measured |
| Moves per second, sustained, on one instance | k6, increasing the number of concurrent games | not measured |
| Moves per second across 3 instances behind Nginx | k6 against `docker-compose.scale.yml` | not measured |
| Memory per live game | heap snapshot at N games ÷ N | not measured |
| Postgres writes per second for finished games | games saved per second at end of game | not measured |
| How soon a timeout is detected after the clock runs out | timestamp of `game.end` minus the deadline | not measured (expected: under ~300ms, from the 250ms poll) |
| Instance takeover after the owner is killed | kill the owner mid-game and time until moves work again | not measured |
| Behaviour after a Redis restart | restart Redis during a load run | not measured |

### Running a load test

1. Start the stack (one instance, or the scaled setup below) and seed users with `npx tsx scripts/seed.ts`.
2. Install [k6](https://k6.io/).
3. Write the scenario in `test/load/ws-game.js`: log in, open a socket, queue, then play moves until the game ends.
4. Run it, for example `k6 run --vus 200 --duration 2m test/load/ws-game.js`, and watch `/metrics` while it runs.
5. Write each result to `test/load/results.md` with the hardware, the settings, and a before and after pair for every optimisation. Then copy the numbers into the table above.

Settings already chosen with performance in mind (not yet measured): one `chess.js` instance is kept per live game; only move deltas are broadcast; each broadcast is turned into JSON once; there is no per-game timer; history uses keyset paging; the Postgres pool and a single pino logger are shared by the whole process.

---

## Scaling to several instances

```powershell
Copy-Item .env.production.example .env.production   # then fill it in
docker compose --env-file .env.production -f docker-compose.scale.yml up --build -d
```

This applies the migrations, then starts three app instances (`app-1`, `app-2`, `app-3`) behind Nginx on port 80. Nginx serves the web client at `/`, the REST API at `/api/` and WebSockets at `/ws`. Postgres and Redis publish no ports. `docker-compose.scale.yml` is complete on its own: don't combine it with `docker-compose.yml`, which is for local development.

How the instances cooperate:

- **Ownership.** The instance that creates a game claims `game:owner:{gameId}` with a 30s TTL and renews it every 10s. Only the owner changes the game.
- **Forwarding commands.** If a player is connected to a different instance, that instance publishes the command on `game:cmd:{gameId}`. The owner runs it through its `GameActor` and replies on `game:cmd:{gameId}:reply:{commandId}`.
- **Sending events.** The owner publishes events on `game:events:{gameId}`. Every instance passes them to its own sockets for that game.
- **One socket per player.** A new connection is announced to every instance, so an older socket on another instance is closed.
- **Takeover.** When an instance shuts down cleanly it releases its games and tells the others at once. If it crashes, its ownership key expires and another instance picks up the game at its next orphan scan (every 10s), rebuilding it from the Redis snapshot and setting its timeout again.

To check takeover on a running stack, `node test/scale/failover.mjs` crashes and then stops the instance that owns a live game. In one run on a development laptop, play resumed 36.0s after a crash (the lock has to expire first) and 3.3s after a clean stop.

---

## Security and observability

- **Passwords** are hashed with Argon2id.
- **Access tokens** are signed with RS256. **Refresh tokens** last 30 days, are stored hashed in Redis, and are replaced on every refresh by an atomic Lua script. An old refresh token never works again.
- **HTTP rate limits** use token buckets in Redis: login 5 per 15 min, register 5 per 15 min, refresh 20 per 15 min, and other `/auth` routes 100 per 15 min. WebSocket messages have their own limits (see above).
- **Headers and origins:** `helmet`, CORS and a WebSocket origin check, all driven by `ALLOWED_ORIGINS`. JSON bodies are capped at 1 MB.
- **Logs** are structured JSON from pino. `src/lib/audit.ts` records events such as startup, shutdown and suspicious activity.
- **Metrics** are exposed with prom-client at `/metrics` (open in development; in production set `METRICS_TOKEN`, at least 16 characters, and send it as `Authorization: Bearer <token>`): HTTP request counts and durations, plus app-level counters and gauges.

---

## Deployment and CI

- **Dockerfile:** a multi-stage build on `node:22-alpine`. The final image runs as a non-root user (`chess`, uid 1001), uses `dumb-init` so signals reach Node, and has a health check on `/ready`.
- **`web/Dockerfile`:** builds the web client into an Nginx image that uses `nginx.conf`.
- **`.github/workflows/ci.yml`:** runs on pull requests to `master` and before every deploy: typecheck, lint, tests against Postgres 16 and Redis 7, a build check, and the web client's own checks.
- **`.github/workflows/deploy.yml`:** on every push to `master`, runs CI and pushes both images to GHCR. The server is only touched when the repository variable `DEPLOY_ENABLED` is `true`.

### Render and Vercel

Render runs the backend, Postgres and Redis from `render.yaml`. Vercel serves the web client from `vercel.json`. Both provide HTTPS.

1. **Render:** New > Blueprint, and pick this repository. Paste the two keys printed by `node scripts/generate-keys.mjs`. For `ALLOWED_ORIGINS` enter `https://example.com` for now. Note the backend's address once it is live.
2. **Vercel:** Add New > Project, and import this repository with the root directory left as it is. Add the environment variable `VITE_API_URL` with the Render address, for example `https://chess-backend.onrender.com`.
3. **Render:** set `ALLOWED_ORIGINS` on `chess-backend` to the Vercel address, for example `https://my-chess.vercel.app`. No slash at the end.

`VITE_API_URL` is built into the client, so redeploy on Vercel after changing it. Vercel preview addresses can't connect unless they are added to `ALLOWED_ORIGINS`.

On Render's free plans the backend sleeps after 15 minutes without traffic and takes about a minute to wake, Redis keeps nothing across a restart (live games are lost), and Postgres expires after 30 days.

### Your own server

To turn deployment on:

1. On the server, install Docker with Compose and create a folder containing a filled-in `.env.production`. `node scripts/generate-keys.mjs` prints the JWT keys.
2. In the GitHub repository settings, add the secrets `DEPLOY_HOST`, `DEPLOY_USER`, `DEPLOY_SSH_KEY` and `DEPLOY_PATH` (that folder).
3. Add the variable `DEPLOY_ENABLED` with the value `true`.

**HTTPS is not included.** Nginx listens on plain HTTP, so put a TLS proxy or a service such as Cloudflare in front of it before real players sign in, and set `ALLOWED_ORIGINS` to the `https://` address. The demo users in `scripts/seed.ts` have public passwords, so never seed a public server.

---

## Project layout

```text
src/
├── config/env.ts               Zod-checked environment
├── domain/                     PURE: no I/O
│   ├── game.ts                 Game (wraps chess.js): moves, draws, resign, flag, PGN
│   ├── clock.ts                Monotonic clock with increments
│   ├── rating.ts               Glicko-2
│   ├── result.ts / types.ts
├── db/                         Drizzle schema, client, migrations, repos
├── redis/                      keys, pubsub, Lua scripts and their loader
├── http/                       Express app, routes, Zod schemas, middleware
├── ws/                         gateway, connection, protocol, registry, handlers/
├── services/                   gameService, gameActor, gameRegistry, gameOwnership,
│                               matchmaking, presence, rating, auth
├── workers/                    timeoutWorker, matchmakerWorker, abandonmentWorker
├── lib/                        logger, crypto, rateLimiter, audit
└── main.ts                     startup and graceful shutdown
test/
├── unit/                       pure and isolated tests
└── integration/                HTTP and Postgres tests
scripts/seed.ts                 demo users and demo bot
docker-compose.yml              local Postgres, Redis and app
docker-compose.scale.yml        production: 3 instances, Nginx, web client
nginx.conf                      load balancer and WebSocket upgrade
```

### Out of scope

The project deliberately leaves out chat, tournaments, puzzles, engine analysis, chess variants and native apps.
