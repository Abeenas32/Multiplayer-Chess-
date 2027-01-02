/**
 * Times the history, profile and leaderboard endpoints and counts their queries.
 * Wipes its database, so it only runs on one whose name ends in _bench:
 *
 *   DATABASE_URL=postgres://.../chess_bench REDIS_URL=redis://.../7 npx tsx test/load/pages.ts
 */
import type { AddressInfo } from "node:net";
import { performance } from "node:perf_hooks";
import { Redis } from "ioredis";
import { closePool, createDb, createPool } from "../../src/db/client.js";
import { games, moves, ratingHistory, ratings, users } from "../../src/db/schema.js";
import { createHttpApp } from "../../src/http/server.js";

const PLAYERS = 1_000;
const GAMES = 100;
const MOVES = 60;
const REQUESTS = 300;

const url = process.env.DATABASE_URL ?? "";
if (!new URL(url).pathname.endsWith("_bench")) throw new Error("DATABASE_URL must name a database ending in _bench");

const pool = createPool(url);
const db = createDb(url);
const redis = new Redis(process.env.REDIS_URL!);

await pool.query("TRUNCATE rating_history, ratings, moves, games, users CASCADE");
const ids = Array.from({ length: PLAYERS }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
await db.insert(users).values(ids.map((id, i) => ({ id, username: `bench${i}` })));
for (const timeControlBucket of ["bullet", "blitz", "rapid"] as const) {
  await db.insert(ratings).values(ids.map((userId, i) => ({ userId, timeControlBucket, rating: 1000 + i })));
}
const uci = ["g1f3", "g8f6", "f3g1", "f6g8"];
for (let i = 0; i < GAMES; i += 1) {
  const id = `10000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
  const at = new Date(Date.UTC(2026, 0, 1) + i * 3_600_000);
  await db.insert(games).values({
    id,
    whiteId: ids[0]!,
    blackId: ids[i + 1]!,
    timeControl: { initialMs: 180_000, incrementMs: 2_000 },
    status: "finished",
    result: "1-0",
    resultReason: "resignation",
    pgn: "1. Nf3 Nf6 ".repeat(MOVES / 2),
    finalFen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
    startedAt: at,
    endedAt: at,
  });
  await db.insert(moves).values(
    Array.from({ length: MOVES }, (_, ply) => ({ gameId: id, ply, san: "Nf3", uci: uci[ply % 4]!, timeSpentMs: 0 })),
  );
  const change = { rating: 1500, deviation: 350, volatility: 60 };
  await db.insert(ratingHistory).values({ userId: ids[0]!, gameId: id, before: change, after: change });
}
await pool.query("ANALYZE");

let queries = 0;
const query = pool.query.bind(pool) as (...args: unknown[]) => unknown;
Object.assign(pool, { query: (...args: unknown[]) => ((queries += 1), query(...args)) });

const server = createHttpApp({ redis }).listen(0);
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const results: Record<string, string | number>[] = [];
for (const [page, path] of [
  ["History (20 games)", `/users/${ids[0]}/games?limit=20`],
  ["Profile", `/users/${ids[0]}`],
  ["Leaderboard", "/leaderboard?bucket=blitz"],
] as const) {
  const load = async (): Promise<number> => {
    const response = await fetch(base + path);
    if (!response.ok) throw new Error(`${path}: ${response.status}`);
    return (await response.arrayBuffer()).byteLength;
  };
  const bytes = await load();
  for (let i = 0; i < 50; i += 1) await load(); // warm up
  queries = 0;
  const times: number[] = [];
  for (let i = 0; i < REQUESTS; i += 1) {
    const start = performance.now();
    await load();
    times.push(performance.now() - start);
  }
  times.sort((a, b) => a - b);
  const at = (q: number): string => times[Math.floor(q * REQUESTS)]!.toFixed(1);
  results.push({ page, "queries/request": +(queries / REQUESTS).toFixed(2), "p50 ms": at(0.5), "p99 ms": at(0.99), "KB": (bytes / 1024).toFixed(1) });
}
console.table(results);

server.close();
server.closeAllConnections();
redis.disconnect();
await closePool();
process.exit(0); // the metrics timer would keep it running
