# PROTOCOL.md — HTTP & WebSocket Contract

## 1. REST API (`src/http/`)

All endpoints validate params/query/body with Zod (`src/http/schemas.ts`) and map `AppError` + `ZodError` to consistent JSON via `errorHandler`.

- `POST /auth/register` — `{ username, password }` → Argon2id hash
- `POST /auth/login` — `{ username, password }` → `{ accessToken, refreshToken }`
- `POST /auth/guest` — creates guest user (random username, `password_hash: null`)
- `POST /auth/refresh` — `{ refreshToken }` → rotates refresh token; replaying old token fails
- `POST /auth/logout` — revokes refresh token in Redis (requires auth)
- `GET /users/:id` — profile and ratings
- `GET /users/:id/games?cursor=` — keyset-paginated finished games (`WHERE ended_at < $cursor`), each with `moveCount` but not its moves
- `GET /games/:id` — finished game metadata + moves
- `GET /games/:id/pgn` — PGN export
- `GET /leaderboard?bucket=blitz` — top players for bucket (`bullet | blitz | rapid`), up to 30 s old
- `GET /friends` — `{ friends: [{ id, username, online }], incoming, outgoing }` (registered accounts)
- `POST /friends/requests` — `{ username }` or `{ userId }` → `{ status: "requested" | "friends" }`; asking someone who already asked you accepts
- `POST /friends/:id/accept`, `DELETE /friends/:id` — accept; decline, cancel or remove
- `POST /rooms` — `{ timeControl, friendId? }` → room; `friendId` invites an online friend
- `GET /rooms/:code`, `DELETE /rooms/:code` — look at a room; the host closes it
- `POST /rooms/:code/join` → `{ gameId }`, `POST /rooms/:code/decline` — take the seat; turn down an invite
- `GET /health` — liveness/readiness check
- `GET /metrics` — Prometheus metrics

## 2. WebSocket Gateway (`src/ws/`)

- **Auth:** Verify `accessToken` during `handleUpgrade(req, socket)` before upgrading.
- **Background sockets:** `/ws?background=1` is refused with `error` code `connected_elsewhere` when the user already has a socket, so an idle page never takes over a live game. Without it, the new socket replaces the old one.
- **Framing:** Disable `permessage-deflate`. Enforce max message size and per-connection token-bucket rate limit.
- **Heartbeat:** Ping every 20s; `terminate()` dead sockets on missed pong.
- **Parsing:** `parseMessage(raw)` validates against Zod discriminated union; malformed input returns `{ type: "error", ... }` without crashing.

### Client → Server
- `auth` — `{ type: "auth", token: string }`
- `queue.join` — `{ type: "queue.join", timeControl: string }`
- `queue.leave` — `{ type: "queue.leave" }`
- `game.join` — `{ type: "game.join", gameId: string }`
- `game.move` — `{ type: "game.move", gameId: string, move: string, ply: number }`
- `game.resign` — `{ type: "game.resign", gameId: string }`
- `game.draw.offer` — `{ type: "game.draw.offer", gameId: string }`
- `game.draw.accept` — `{ type: "game.draw.accept", gameId: string }`
- `game.draw.decline` — `{ type: "game.draw.decline", gameId: string }`
- `ping` — `{ type: "ping", ts?: number }`

### Server → Client
- `auth.ok` — `{ type: "auth.ok", userId: string, username: string }`
- `queue.matched` — `{ type: "queue.matched", gameId: string, color: "w" | "b", opponent: { id, username, rating }, timeControl: string }`
- `game.state` — full authoritative state + current clocks (always sent on `game.join` / reconnect)
- `game.move` — compact delta `{ type: "game.move", gameId, ply, uci, san, clocks }`
- `game.clock` — periodic sync `{ type: "game.clock", gameId, whiteMs, blackMs }` (every 5–10s)
- `game.end` — `{ type: "game.end", gameId, result, reason, clocks }`
- `game.draw.offered` — `{ type: "game.draw.offered", gameId, by }`
- `opponent.status` — `{ type: "opponent.status", gameId, status: "connected" | "disconnected" }`
- `friends.changed` — `{ type: "friends.changed", notice?: { kind: "request" | "accepted", username } }` (fetch `/friends` again)
- `room.invite` — `{ type: "room.invite", code, from: { id, username }, timeControl }`
- `room.declined` — `{ type: "room.declined", code, username }`
- `error` — `{ type: "error", code: string, message: string }`
- `pong` — `{ type: "pong", ts?: number }`
