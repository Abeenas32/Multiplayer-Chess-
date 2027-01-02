/**
 * Plays many games at once and times them. Each virtual user plays both sides of
 * one game, so it knows when a move was sent and when both players got it.
 *
 *   k6 run -e GAMES=100 test/load/ws-game.js
 *
 * Start the server with CLIENT_IP_HEADER=x-load-ip, so every user counts as a
 * different visitor for the sign-up limit. Never point it at the live site.
 *
 *   GAMES    games at once (100)
 *   THINK    ms before each reply (1000); below 500 the server's move limit kicks in
 *   RAMP     seconds to start all games (15)
 *   MEASURE  seconds to measure once they all run (30)
 *   QUICK    1 = four-move checkmates, to time starting and saving games
 *   IDLE     1 = nobody moves, to time how soon a lost clock ends the game
 *   URLS     servers, comma separated; the two players use different ones
 */
import http from "k6/http";
import { sleep } from "k6";
import exec from "k6/execution";
import { Counter, Trend } from "k6/metrics";
import { WebSocket } from "k6/websockets";

const setting = (name, fallback) => Number(__ENV[name] || fallback);
const GAMES = setting("GAMES", 100);
const THINK = setting("THINK", 1000);
const RAMP = setting("RAMP", 15);
const IDLE = setting("IDLE", 0) === 1;
const QUICK = setting("QUICK", 0) === 1;
const MEASURE = setting("MEASURE", IDLE ? 65 : 30);
const SETTLE = 5;
const URLS = (__ENV.URLS || "http://127.0.0.1:3100").split(",");

/** One long legal game that never repeats a position; its last mover then resigns. */
const LONG =
  "f2f4 a7a5 e2e4 a5a4 e1e2 d7d6 d1e1 h7h5 f4f5 a4a3 c2c3 b8c6 g1h3 a8a7 b2a3 c8d7 e4e5 g7g6 e1d1 c6a5 g2g4 d8a8 e2f3 d7c8 a3a4 a5c4 f5f6 c4a5 g4h5 a8b8 d1b3 e7e6 f1d3 d6e5 b1a3 b7b5 h5g6 f8d6 a3b1 f7g6 d3e4 g8h6 d2d3 h8h7 c1g5 h7e7 e4d5 e7f7 f3e4 f7f8 g5d2 h6f5 h3f2 f8f6 f2h3 e6d5 e4f3 f6f7 b3b2 c8d7 b2c1 d6f8 d2f4 f8b4 h3g5 b8b6 c1d1 d7c6 g5e4 f5d4 f3g2 a5b3 h1g1 f7h7 a2b3 h7f7 a1a2 e5f4 c3c4 a7a4 b1a3 e8f8 a3b5 b4d2 d1g4 c6d7 g4e6 d5e4 e6d5 f7f6 g1h1 b6b7 a2b2 b7a8 h1e1 a4a1 d5d4 a8a5 e1e4 f6f7 d4a7 a5b6 d3d4 b6b7 a7a8 b7c8 a8d5 a1h1 d5d7 d2c3 e4f4 h1c1 b2d2 c1a1 d7c7 c8b7 f4e4 f7f4 d2c2 c3b4";
const MOVES = (QUICK ? "f2f3 e7e5 g2g4 d8h4" : LONG).split(" ");

const moveTime = new Trend("move_both_ms", true);
const timeoutDelay = new Trend("timeout_delay_ms", true);
const startTime = new Trend("game_start_ms", true);
const moves = new Counter("moves");
const finished = new Counter("games_finished");
const errors = new Counter("ws_errors");

export const options = {
  scenarios: {
    games: {
      executor: "per-vu-iterations",
      vus: GAMES,
      iterations: 1,
      maxDuration: `${RAMP + SETTLE + MEASURE + 30}s`,
      gracefulStop: "1s",
    },
  },
  summaryTrendStats: ["med", "p(95)", "p(99)", "max", "count"],
};

const json = { "content-type": "application/json" };

function guest(url, side) {
  const ip = `10.${side}.${exec.vu.idInTest >> 8}.${exec.vu.idInTest & 255}`;
  const response = http.post(`${url}/auth/guest`, "{}", { headers: { ...json, "x-load-ip": ip } });
  if (response.status !== 201) exec.test.abort(`guest: ${response.status} ${response.body}`);
  return { url, token: response.json("accessToken") };
}

const post = async (player, path, body) => {
  const headers = { ...json, authorization: `Bearer ${player.token}` };
  const response = await http.asyncRequest("POST", player.url + path, JSON.stringify(body), { headers });
  if (response.status >= 400) throw new Error(`${path}: ${response.status} ${response.body}`);
  return response.json();
};

export default function () {
  sleep((RAMP * (exec.vu.idInTest - 1)) / GAMES);
  const from = exec.scenario.startTime + (RAMP + SETTLE) * 1000;
  const until = from + MEASURE * 1000;
  const measuring = () => Date.now() >= from && Date.now() < until;
  const players = [0, 1].map((side) => guest(URLS[(exec.vu.idInTest + side) % URLS.length], side));

  let game = null;
  let over = false;
  let round = 0;
  const say = (player, message) => player.socket.send(JSON.stringify(message));
  const leave = () => {
    if (over) return;
    over = true;
    for (const { socket } of players) socket.close();
  };
  const fail = (what) => {
    if (over) return;
    errors.add(1);
    console.error(what);
  };

  const join = () => {
    game.joined = 0;
    for (const player of players) say(player, { type: "game.join", gameId: game.id });
  };

  async function start() {
    const began = Date.now();
    game = { joined: 0, sentAt: 0, got: 0, ended: 0, began };
    const [host, other] = round++ % 2 ? [players[1], players[0]] : players;
    try {
      const { code } = await post(host, "/rooms", { timeControl: IDLE ? "bullet" : "rapid" });
      game.id = (await post(other, `/rooms/${code}/join`, {})).gameId;
      join();
    } catch (error) {
      fail(String(error));
      leave();
    }
  }

  function move(ply) {
    if (over) return;
    if (Date.now() >= until) return leave();
    const mover = players.find(({ color }) => color === (ply % 2 === 0 ? "w" : "b"));
    if (ply >= MOVES.length) return say(mover, { type: "game.resign", gameId: game.id });
    game.sentAt = Date.now();
    game.got = 0;
    say(mover, { type: "game.move", gameId: game.id, move: MOVES[ply], ply });
  }

  function onMessage(player, message) {
    if (message.type === "auth.ok") {
      player.ready = true;
      if (players.every(({ ready }) => ready)) start();
    } else if (message.type === "queue.matched") {
      player.color = message.color;
    } else if (message.type === "game.state") {
      if (++game.joined < 2) return;
      if (message.ply === 0) startTime.add(Date.now() - game.began);
      if (IDLE) game.flagAt = Date.now() + message.clocks.whiteMs;
      else setTimeout(() => move(message.ply), Math.random() * THINK);
    } else if (message.type === "game.move") {
      if (++game.got < 2) return;
      if (measuring()) {
        moveTime.add(Date.now() - game.sentAt);
        moves.add(1);
      }
      const next = message.ply + 1;
      const current = game;
      setTimeout(() => game === current && !game.ended && move(next), THINK);
    } else if (message.type === "game.end") {
      if (++game.ended < 2) return;
      if (IDLE) {
        timeoutDelay.add(Date.now() - game.flagAt);
        return leave();
      }
      if (measuring()) finished.add(1);
      if (Date.now() < until) start();
      else leave();
    } else if (message.type === "error") {
      fail(JSON.stringify(message));
      // What the website does: fetch the real position and try again
      if (message.code === "move_failed") setTimeout(() => !over && join(), 1000);
    }
  }

  for (const player of players) {
    player.socket = new WebSocket(`${player.url.replace("http", "ws")}/ws?token=${player.token}`);
    player.socket.onopen = () => say(player, { type: "auth", token: player.token });
    player.socket.onmessage = ({ data }) => onMessage(player, JSON.parse(data));
    player.socket.onerror = (error) => fail(`socket: ${error.error}`);
    player.socket.onclose = () => {
      fail("socket closed early");
      leave();
    };
  }
  setTimeout(leave, until + 2000 - Date.now());
}

export function handleSummary({ metrics }) {
  const values = (name) => metrics[name]?.values;
  const total = (name) => values(name)?.count ?? 0;
  const result = {
    games: GAMES,
    movesPerSecond: Math.round(total("moves") / MEASURE),
    gamesFinishedPerSecond: +(total("games_finished") / MEASURE).toFixed(1),
    errors: total("ws_errors"),
    moveMs: values("move_both_ms"),
    gameStartMs: values("game_start_ms"),
    timeoutDelayMs: values("timeout_delay_ms"),
  };
  return { stdout: `${JSON.stringify(result)}\n` };
}
