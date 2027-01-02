/** The real server, with real sockets: what a browser gets, and what a cheat could try. */
import type { AddressInfo } from "node:net";
import { v4 as uuidv4 } from "uuid";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { loadEnv } from "../../src/config/env.js";
import { users } from "../../src/db/schema.js";
import { createAccessToken } from "../../src/lib/crypto.js";
import { createLogger } from "../../src/lib/logger.js";
import { startServer, type RunningServer } from "../../src/main.js";
import { getGameService } from "../../src/services/gameService.js";
import { RedisKeys } from "../../src/redis/keys.js";
import { getTestDb, getTestRedis } from "./setup.js";

const ORIGIN = "https://chess.example";
type Message = Record<string, unknown> & { type: string };

let server: RunningServer;
let url: string;
const sockets: WebSocket[] = [];
const started: { gameId: string; userId: string }[] = [];

beforeAll(async () => {
  process.env.ALLOWED_ORIGINS = ORIGIN; // the gateway reads it from here
  server = await startServer({ ...loadEnv(), PORT: 0 }, createLogger({ level: "fatal" }));
  url = `ws://127.0.0.1:${(server.httpServer.address() as AddressInfo).port}/ws`;
});
afterAll(() => server.shutdown("test"));
afterEach(async () => {
  sockets.splice(0).forEach((socket) => socket.terminate());
  // The database is wiped next, so no game may still be saving
  for (const { gameId, userId } of started.splice(0)) {
    await getGameService().handleResign(userId, gameId).catch(() => {});
    await expect.poll(() => getTestRedis().exists(RedisKeys.gameState(gameId)), { timeout: 4_000 }).toBe(0);
  }
});

const open = (token: string, query = "", origin = ORIGIN): WebSocket => {
  const socket = new WebSocket(`${url}?token=${token}${query}`, { origin });
  sockets.push(socket);
  socket.on("error", () => {});
  return socket;
};
const closed = (socket: WebSocket) => new Promise<number>((done) => socket.on("close", (code) => done(code)));

class Player {
  readonly messages: Message[] = [];
  readonly closed: Promise<number>;
  private constructor(
    readonly id: string,
    readonly token: string,
    private readonly socket: WebSocket,
  ) {
    socket.on("message", (data: Buffer) => this.messages.push(JSON.parse(data.toString()) as Message));
    this.closed = closed(socket);
  }
  static async connect(id?: string, query = ""): Promise<Player> {
    const userId = id ?? uuidv4();
    if (!id) await getTestDb().insert(users).values({ id: userId, username: `u_${userId.slice(0, 8)}` });
    const token = await createAccessToken(userId);
    const player = new Player(userId, token, open(token, query));
    player.socket.on("open", () => player.say({ type: "auth", token }));
    return player;
  }
  raw = (data: string | Buffer) => this.socket.send(data);
  say = (message: object) => this.raw(JSON.stringify(message));
  drop = () => this.socket.terminate();
  /** The first message of this type, now or soon. */
  async next(type: string, match: (message: Message) => boolean = () => true): Promise<Message> {
    const deadline = Date.now() + 4_000;
    for (;;) {
      const found = this.messages.find((message) => message.type === type && match(message));
      if (found) return found;
      if (Date.now() > deadline) throw new Error(`no ${type}; got ${JSON.stringify(this.messages.slice(-3))}`);
      await new Promise((done) => setTimeout(done, 5));
    }
  }
  error = (code: string) => this.next("error", (message) => message.code === code);
  count = (type: string) => this.messages.filter((message) => message.type === type).length;
}

async function game(initialMs = 60_000) {
  const [white, black] = [await Player.connect(), await Player.connect()];
  const gameId = uuidv4();
  const name = (player: Player) => ({ id: player.id, username: player.id.slice(0, 8) });
  await getGameService().createGame(gameId, name(white), name(black), { initialMs, incrementMs: 0 });
  started.push({ gameId, userId: white.id });
  await Promise.all([white.next("auth.ok"), black.next("auth.ok")]);
  for (const player of [white, black]) player.say({ type: "game.join", gameId });
  await Promise.all([white.next("game.state"), black.next("game.state")]);
  const move = (player: Player, uci: string, ply: number) => player.say({ type: "game.move", gameId, move: uci, ply });
  return { white, black, gameId, move };
}

describe("connecting", () => {
  it("refuses a bad token, a missing one, and another website", async () => {
    const { token } = await Player.connect();
    for (const socket of [open("forged"), open(""), open(token, "", "https://evil.example")]) {
      expect(await closed(socket)).toBe(1006);
    }
  });

  it("answers junk with an error, and keeps working", async () => {
    const player = await Player.connect();
    await player.next("auth.ok");
    const junk = ["not json", "[]", "null", "{}", '{"type":"nope"}', '{"type":"ping","extra":1}', Buffer.from([0xff, 0])];
    junk.forEach(player.raw);
    player.say({ type: "ping", ts: 7 });
    expect(await player.next("pong")).toEqual({ type: "pong", ts: 7 });
    expect(player.count("error")).toBe(junk.length);
  });

  it("drops a message that is far too big", async () => {
    const player = await Player.connect();
    await player.next("auth.ok");
    player.raw("x".repeat(20_000));
    expect(await player.closed).toBe(1009);
  });

  it("disconnects someone flooding it", async () => {
    const player = await Player.connect();
    await player.next("auth.ok");
    for (let i = 0; i < 80; i += 1) player.say({ type: "ping" });
    expect(await player.closed).toBe(1008);
  });

  it("gives the newest tab the connection, but not to a page in the background", async () => {
    const first = await Player.connect();
    await first.next("auth.ok");
    const idle = await Player.connect(first.id, "&background=1");
    await idle.error("connected_elsewhere");
    const second = await Player.connect(first.id);
    await first.error("replaced_by_new_connection");
    expect(await first.closed).toBe(4000);
    await second.next("auth.ok");
  });
});

describe("playing", () => {
  it("plays a whole game: both see every move, the result, and a saved game", async () => {
    const { white, black, gameId, move } = await game();
    const moves = ["e2e4", "e7e5", "f1c4", "b8c6", "d1h5", "g8f6", "h5f7"];
    for (const [ply, uci] of moves.entries()) {
      move(ply % 2 ? black : white, uci, ply);
      await Promise.all([white, black].map((player) => player.next("game.move", (message) => message.uci === uci)));
    }
    for (const player of [white, black]) {
      expect((await player.next("game.end")).result).toEqual({ result: "1-0", reason: "checkmate", winner: "w" });
      expect(player.count("game.move")).toBe(7);
    }
    const http = url.replace("ws:", "http:").replace("/ws", "");
    await expect.poll(async () => (await fetch(`${http}/games/${gameId}`)).status).toBe(200);
    const saved = (await (await fetch(`${http}/games/${gameId}`)).json()) as { moves: { uci: string }[] };
    expect(saved.moves.map(({ uci }) => uci)).toEqual(moves);
  });

  it("applies one of two moves sent at the same moment", async () => {
    const { white, black, move } = await game();
    move(white, "e2e4", 0);
    move(white, "d2d4", 0);
    await white.next("error");
    move(black, "e7e5", 1);
    await white.next("game.move", (message) => message.uci === "e7e5");
    expect(black.count("game.move")).toBe(2);
  });

  it("refuses illegal moves, moving for the other side, and a stranger", async () => {
    const { white, black, gameId, move } = await game();
    move(black, "e7e5", 0);
    move(white, "e2e5", 0);
    await Promise.all([black.next("error"), white.next("error")]);

    const stranger = await Player.connect();
    await stranger.next("auth.ok");
    stranger.say({ type: "game.join", gameId });
    await stranger.error("not_participant");
    move(stranger, "e2e4", 0);
    stranger.say({ type: "game.resign", gameId });
    await expect.poll(() => stranger.messages.filter(({ code }) => code === "not_in_game").length).toBe(2);
    expect(white.count("game.move") + white.count("game.end")).toBe(0);
  });

  it("won't accept a draw nobody offered", async () => {
    const { white, black, gameId } = await game();
    black.say({ type: "game.draw.accept", gameId });
    await black.next("error");
    white.say({ type: "game.draw.offer", gameId });
    await black.next("game.draw.offered");
    white.say({ type: "game.draw.accept", gameId }); // their own offer
    await white.next("error");
    black.say({ type: "game.draw.accept", gameId });
    expect((await white.next("game.end")).result).toMatchObject({ result: "1/2-1/2", reason: "agreement" });
  });

  it("ends the game soon after the clock runs out, with nobody doing anything", async () => {
    const start = Date.now();
    const { white, black } = await game(1_000);
    expect((await black.next("game.end")).result).toMatchObject({ reason: "timeout", winner: "b" });
    await white.next("game.end");
    expect(Date.now() - start).toBeLessThan(2_000);
  });

  it("gives a player who comes back the board and the clock, and tells the opponent", async () => {
    const { white, black, gameId, move } = await game();
    move(white, "e2e4", 0);
    await black.next("game.move");
    white.drop();
    await black.next("opponent.status", ({ status }) => status === "disconnected");
    const back = await Player.connect(white.id);
    await back.next("auth.ok");
    back.say({ type: "game.join", gameId });
    const state = (await back.next("game.state")) as unknown as { ply: number; clocks: { blackMs: number } };
    expect(state.ply).toBe(1);
    expect(state.clocks.blackMs).toBeLessThan(60_000);
    expect(state.clocks.blackMs).toBeGreaterThan(55_000);
    await black.next("opponent.status", ({ status }) => status === "connected");
  });
});
