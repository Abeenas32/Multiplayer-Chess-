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

These say nothing about many players at once. That still has to be measured.

## Postgres down while a game ends (2 January 2027)

Postgres was stopped mid-game and one player resigned. The opponent got `game.end` after 12 ms. Postgres came back about 6 seconds later, and the game and its ratings were saved 28 seconds after that. Measured once.
