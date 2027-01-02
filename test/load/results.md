# Measured results

Only numbers that were really measured go here.

## History, profile and leaderboard (2 January 2027)

One request at a time with `test/load/pages.ts`: 300 requests per page after 50 to warm up. The database holds 1,000 players, and the player asked about has 100 games of 60 moves.

Everything ran on one laptop (AMD Ryzen 5 7535HS, 15 GB, Windows 11, Node 26.14) with Postgres and Redis in Docker. Old and new code took turns, two rounds each, and both rounds are shown. Times vary a lot between rounds; the query counts and sizes don't.

| Page | | Queries | p50 (ms) | p99 (ms) | Response |
|---|---|---:|---:|---:|---:|
| History, 20 games | before | 22 | 30.8 / 39.4 | 64.5 / 103.8 | 177.8 KB |
| | after | 2 | 9.0 / 12.2 | 22.1 / 40.0 | 15.2 KB |
| Profile | before | 5 | 7.7 / 12.2 | 11.9 / 41.8 | 2.5 KB |
| | after | 3 | 5.2 / 6.9 | 10.1 / 17.1 | 2.5 KB |
| Leaderboard | before | 1 | 4.6 / 7.1 | 10.1 / 14.7 | 7.9 KB |
| | after | 0 (cached) | 2.5 / 3.0 | 8.2 / 7.2 | 7.9 KB |

What changed: history counts moves instead of sending them, the profile reads all ratings in one query and runs its queries together, and the leaderboard is kept in Redis for 30 seconds.

These say nothing about many players at once. That is measured below.

## Postgres down while a game ends (2 January 2027)

Postgres was stopped mid-game and one player resigned. The opponent got `game.end` after 12 ms. Postgres came back about 6 seconds later, and the game and its ratings were saved 28 seconds after that. Measured once.

## Many games at once (2 January 2027)

`test/load/ws-game.js` with k6 2.4.0. Every virtual user plays both sides of one game: two sockets, a private room, then one move a second. "Move time" runs from sending a move until **both** players have it, in whole milliseconds. Rate limits stayed on.

Same laptop as above (12 threads), with k6, Postgres, Redis and everything else on it at the same time and only 1 to 2 GB of memory free. So these are figures for this laptop, not for Render. One run each, 20 to 30 seconds long, unless it says otherwise.

### One server

| Games | Moves/s | p50 (ms) | p95 (ms) | p99 (ms) | CPU of one core |
|---:|---:|---:|---:|---:|---:|
| 100 | 98 | 10 | 21 | 28 | 24% |
| 200 | 196 | 16 | 41 | 69 | 45% |
| 300 | 289 | 25 | 80 | 166 | 55% |
| 500 | 370 | 150 | 440 | 490 | 90% |

300 games run comfortably. At 500 the server is full: players should make about 500 moves a second and only get 370. With 800 games (measured just before the second change below) it used the whole core, and about one game in six failed to start because new players waited more than 5 seconds for a database connection.

### What was changed

Both changes are in `src/domain/game.ts`.

| 100 games, one server | Moves/s | p50 (ms) | p99 (ms) | CPU of one core | One move in `Game.applyMove` |
|---|---:|---:|---:|---:|---:|
| Before (two runs) | 78 / 83 | 233 / 167 | 945 / 728 | 68% / 71% | 3.7 to 5.6 ms |
| Promotion check lists legal moves only when needed | 99 | 8 | 28 | 22% | 0.63 ms |
| Plain moves go to chess.js as squares, not text | 98 | 10 | 28 | 24% | 0.30 ms |

The second change makes no difference at 100 games, where the server is mostly idle.

The old promotion check was also wrong: with a pawn able to promote, it refused every other move.

### Three servers, no Nginx

300 games with the two players always on different servers: 295 moves/s, p50 16 ms, p95 89 ms, p99 254 ms, and 25 to 28% of a core each. The highest load three servers can take was not measured; k6 and the servers share one laptop.

### Short games

Four-move checkmates, each in a new room, for 15 seconds.

| Pairs of players | Games finished/s | Move p50 / p99 (ms) | CPU of one core |
|---:|---:|---:|---:|
| 50 | 25.7 | 15 / 54 | 76% |
| 100 | 34.0 | 61 / 223 | 96% |

All 1,263 games of both runs were in Postgres with all four moves. These games are unrated, so rating updates are not included.

### Memory

Heap after a forced garbage collection: 20.6 MB with no games, 28.6 MB with 200 games of up to about 30 moves. That is about 41 KB per game, including both sockets.

### Lost clocks

200 games where nobody moves: `game.end` arrived 173 ms after the clock ran out (p50), 260 ms at p99 and 269 ms at most.

### Redis restart

Redis restarted while 100 games were running (back after 1.3 seconds). Moves fell from 100 to about 28 a second for two seconds, then returned to 96 to 102. Players whose move failed rejoined and sent it again, as the website does. No game was lost.

The first attempts found a crash: a command that couldn't be sent to another server stopped the whole process 5 seconds later. Since the fix, the server survived 9 restarts in a minute and about 25 seconds of having its Redis connections cut many times a second. The old code died in both tests.

### A server killed mid-game

Two servers, one game, the owner killed: moves worked again after 42 seconds, in two runs out of two. Its lock has to expire (30 s) and the next scan has to find the game (every 10 s).
