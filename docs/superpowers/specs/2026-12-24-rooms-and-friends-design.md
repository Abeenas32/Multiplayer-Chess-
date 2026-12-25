# Rooms and friends

Approved 2026-12-24.

## Why
The site is new, so matchmaking often finds nobody. A link sent to a friend always works, and friends make it easy to play again.

## Rooms
- "Play a friend" on the Play page: pick bullet, blitz or rapid, get a link (`/room/K7QM2P`) and a 6-character code.
- Opening the link or typing the code joins. Guests can create and join. Someone signed out is sent to sign in or play as a guest, then back to the room.
- The game starts when the second player joins, with random colours. A room is used once and expires after 30 minutes. The creator can cancel it.
- Room games are unrated and marked "Unrated" in history.

## Friends (registered accounts only)
- Friends page: add by exact username; accept, decline, cancel, remove.
- "Add friend" on profiles and after a game.
- Count of waiting requests on the menu.
- Green light when a friend has the site open. Online friends have an Invite button: pick a time control, a room is created, the friend gets a pop-up with Join and Decline.
- If two people request each other, they become friends.

## Not included
Chat, group rooms, spectators, email invites, blocking.

## Approaches
1. **Rooms in Redis, friendships in Postgres (chosen).** Rooms are short-lived and need an atomic claim, which Redis does with expiry built in. Friendships must last.
2. Rooms in Postgres: survives a Redis restart, but needs cleanup and gains little, as live games are in Redis too.
3. Reuse the matchmaking queue with a private key per room: no new game path, but rating windows and re-queueing get in the way.

## Rules for the builder
- Commands go over REST, so they work before a socket is open; live updates go over the existing socket.
- Claiming a room is atomic: two people opening a link together give one game.
- `rated` is part of the game, survives a server takeover, and is stored in Postgres. Existing games count as rated.
- Online means a live socket on any instance. The app must hold its socket open on every signed-in page.
- Only friends can invite or see online status.
- Requests, invites and room creation are rate limited.
- The single-writer rule for games is unchanged.
