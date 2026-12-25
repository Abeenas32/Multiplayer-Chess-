# Rooms and friends: implementation plan

**Goal:** private unrated games by link, and friends with online status, requests and invites.
**Spec:** docs/superpowers/specs/2026-12-24-rooms-and-friends-design.md
**Built:** in one session, tests alongside each task.

1. **Unrated games.** `rated` on `CreateGameInput`, `GameSnapshot` (missing means true, for games saved before the deploy), `games.rated`, `game.state`. `endGame` skips ratings when false.
2. **Online status.** `onlineService`: `online:{userId}` = instance id, 60 s expiry, refreshed every 20 s, removed only by the instance that set it.
3. **Friends.** `friendships(user_a, user_b, requested_by, accepted_at)`, one row per pair with ids sorted, so crossed requests become a friendship in one statement. `GET /friends`, `POST /friends/requests`, `POST /friends/:id/accept`, `DELETE /friends/:id`. Live updates: `friends.changed`.
4. **Rooms.** `room:{code}` JSON, 30 min; `room:{code}:claim` set with NX decides who gets the seat, and cancelling uses the same key. `POST /rooms`, `GET /rooms/:code`, `POST /rooms/:code/join`, `POST /rooms/:code/decline`, `DELETE /rooms/:code`. The start is announced with the existing `queue.matched`. Queueing or joining elsewhere closes your room.
5. **Web.** Friends page, room page, "Play a friend", Add friend button, invite pop-up, menu count. Signed-in pages share one connection between tabs.

**Easy to get wrong, each with a test:** two people joining one room at once; host away when the friend joins; crossed friend requests; guests adding friends; an idle second tab pausing a live game.
