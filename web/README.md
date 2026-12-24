# Chess web client

A React app for the chess backend in the parent folder. It uses only the REST routes and WebSocket messages in [`PROTOCOL.md`](../PROTOCOL.md).

## Run it

Install both packages (the client imports the server's message types), then start the backend as described in the [main README](../README.md).

```bash
npm install          # in the repository root
cd web
npm install
npm run dev          # http://localhost:5173
```

The backend's `ALLOWED_ORIGINS` must contain the exact origin you open, for example `http://localhost:5173`.

| Variable | Used by | Default |
| --- | --- | --- |
| `WEB_PORT` | dev server, e2e | `5173` |
| `BACKEND_URL` | dev server proxy | `http://localhost:3000` |
| `VITE_API_URL` | build | `/api` |
| `VITE_WS_URL` | build | `/ws` on the page's own host |

## Checks

```bash
npm run typecheck
npm run lint
npm test             # unit and component tests
npm run build
npx playwright test  # two real browsers against a running backend
```

The Playwright tests use your installed Chrome; set `E2E_CHANNEL=msedge` for Edge. They create guest users, accounts and games, so point them at a development database. The backend allows 5 login or registration attempts per 15 minutes, so running `account.spec.ts` more than once or twice in that time fails with a rate-limit message.

## How it stays in sync

- `src/lib/socket.ts` owns the single WebSocket: authentication, pings, reconnects, and stepping aside when another tab takes over.
- `src/game/gameReducer.ts` is a pure function from server messages to screen state. Your move shows at once as *pending* and becomes real only when the server echoes it. A rejected move is taken back. A gap in `ply` triggers a fresh `game.join`.
- After a reconnect the pending move is sent again. The server ignores a repeated `ply`, so it cannot be played twice.
- Clocks count down from the last values the server sent. The browser never decides that a player ran out of time.

## Deploy

`web/Dockerfile` builds the client into an Nginx image, and `docker-compose.scale.yml` runs it; see the main README. To host it elsewhere, serve `dist/` with a fallback to `index.html`. On the same origin, proxy `/api/*` to the backend with the `/api` prefix removed, and `/ws` with WebSocket upgrade enabled.

## Not available, because the backend has no support for it

- Private rooms or challenging a friend (marked "Planned" on the landing page)
- Avatars, and changing a username or password
- Lifetime win/loss totals; the dashboard counts recent games only
- Finding your active game from a new device; the game id is remembered per browser
- Time spent per move; the server always records 0
