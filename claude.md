CLAUDE.md

This file provides guidance to Claude Code when building and maintaining this repository.

Project Goal

Build an authoritative, real-time online multiplayer chess backend in TypeScript (Node 22, strict mode). Focus on backend engineering: authoritative state, server-side clocks, reconnection, race-condition elimination, matchmaking, and horizontal scaling.

Tech Stack (Do Not Substitute)

Runtime: Node 22 + TypeScript ("strict": true)

HTTP: Express

WebSockets: ws (raw WebSocket protocol—do not use Socket.IO)

Validation: Zod (z.strictObject for inputs)

Database: PostgreSQL + Drizzle ORM

Cache / Pub-Sub / Queues: Redis (ioredis) + Lua scripts

Chess Logic: chess.js (do not write a custom chess rules engine)

Testing: Vitest, supertest, fast-check, k6 or Artillery

Logging / Metrics: pino, prom-client

Infra: Docker Compose, Nginx, GitHub Actions

Non-Goals (Cut List — Do Not Build)

Unless Phases 0–14 are 100% complete and measured, never implement:

In-game chat, tournaments, puzzles, engine analysis, chess variants, or native mobile apps.

Fancy frontend/CSS (a minimal React + react-chessboard page is enough if needed at Phase 15).

Core Architectural Invariants (Must Never Be Violated)

Authoritative server: Clients send intent ({ gameId, move, ply }), never board state or clock values.

Single writer per game: All mutations for a game (move, resign, draw, timeout, abandonment) must pass sequentially through one GameActor command queue.

Idempotent sequencing (ply): Every move carries expectedPly. Duplicate or stale ply is rejected idempotently without mutating state.

Server owns time: Derive clocks from monotonic timestamps (performance.now() / process.hrtime.bigint()) on demand. Never use per-game setInterval timers. Use one shared 250ms Redis sorted-set poller (timeoutWorker).

Hot/cold storage split: Active games live in memory + Redis (with TTL). Write to Postgres once at game end inside a single transaction (games, moves, ratings, rating_history).

Pure domain layer: src/domain/ (game.ts, clock.ts, rating.ts, result.ts) must have zero I/O (no DB, Redis, HTTP, WS, or filesystem calls).

Optimization Rules (Apply While Coding)

Reuse chess.js instances per active Game rather than re-parsing FEN on every move.

Broadcast deltas, not full boards: Send { ply, uci, san, clocks } on moves; send full game.state only on join/reconnect.

Serialize once: Call JSON.stringify once per broadcast message and send the same string to all recipients.

Disable permessage-deflate on the ws server.

Check socket.bufferedAmount for backpressure; drop/disconnect slow consumers.

Keyset pagination (WHERE ended_at < $cursor) for history—never OFFSET.

Keep the event loop free: Offload PGN export or bulk rating recomputes if heavy; use pg connection pooling and ioredis pipelining.

Execution Workflow

Read @ARCH.md, @PROTOCOL.md, and @TASKS.md before writing code.

Work strictly one phase at a time in order (Phase 0 → Phase 14) from @TASKS.md.

Do not proceed to the next phase until the current phase's Done when check and tests pass.

After every phase, run:

npm run typecheck

npm run lint

npm test

Never claim performance or scale numbers that have not been measured in Phase 13 (test/load/results.md).

Windows / WSL: Keep the repo inside the WSL filesystem (~/projects), never /mnt/c.