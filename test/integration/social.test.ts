import request from "supertest";
import { v4 as uuidv4 } from "uuid";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getDb } from "../../src/db/client.js";
import { users } from "../../src/db/schema.js";
import { Game } from "../../src/domain/game.js";
import { createAccessToken } from "../../src/lib/crypto.js";
import { createRateLimiter } from "../../src/lib/rateLimiter.js";
import { RedisKeys, TIME_CONTROL_BUCKETS } from "../../src/redis/keys.js";
import { createPubSub, getPubSub } from "../../src/redis/pubsub.js";
import { createGameActor } from "../../src/services/gameActor.js";
import { createGameOwnership, getGameOwnership } from "../../src/services/gameOwnership.js";
import { createGameRegistry } from "../../src/services/gameRegistry.js";
import { createGameService, getGameService } from "../../src/services/gameService.js";
import { createMatchmakingService, getMatchmakingService } from "../../src/services/matchmakingService.js";
import { OnlineService } from "../../src/services/onlineService.js";
import { createRatingService } from "../../src/services/ratingService.js";
import { getRoomService } from "../../src/services/roomService.js";
import { createTimeoutWorker } from "../../src/workers/timeoutWorker.js";
import { getTestApp, getTestDb, getTestRedis } from "./setup.js";

interface Someone {
  id: string;
  name: string;
  token: string;
}
interface Lists {
  friends: { id: string; username: string; online: boolean }[];
  incoming: { id: string }[];
  outgoing: { id: string }[];
}
type Body = { code: string; gameId: string | null; status: string; error: string; hostOnline: boolean };

const redis = getTestRedis;
let sent: { userId: string; payload: { type: string } }[] = [];

async function someone(name: string, guest = false): Promise<Someone> {
  const id = uuidv4();
  await getTestDb().insert(users).values({ id, username: name, passwordHash: guest ? null : "hash" });
  return { id, name, token: await createAccessToken(id) };
}

async function call(who: Someone, method: "get" | "post" | "delete", path: string, body?: object) {
  const response = await request(getTestApp())[method](path).set("Authorization", `Bearer ${who.token}`).send(body);
  return { status: response.status, body: response.body as Body };
}
const lists = async (who: Someone) => (await call(who, "get", "/friends")).body as unknown as Lists;
const online = (...people: Someone[]) =>
  Promise.all(people.map(({ id }) => redis().set(RedisKeys.online(id), "test", "EX", 60)));
async function befriend(a: Someone, b: Someone): Promise<void> {
  await call(a, "post", "/friends/requests", { userId: b.id });
  await call(b, "post", `/friends/${a.id}/accept`);
}
const typesSentTo = (who: Someone) => sent.filter(({ userId }) => userId === who.id).map(({ payload }) => payload.type);

let sam: Someone;
let alex: Someone;
let guest: Someone;

beforeAll(() => {
  const url = process.env.REDIS_URL!;
  createRateLimiter(redis());
  createGameRegistry({ redis: redis() });
  const ownership = createGameOwnership({ redis: redis(), instanceId: "test" });
  const pubsub = createPubSub({ redis: redis(), redisUrl: url, instanceId: "test" });
  createGameActor({ ownership, pubsub });
  createRatingService();
  createTimeoutWorker(redis());
  createGameService({ redis: redis() });
  createMatchmakingService({ redis: redis() });
});
afterAll(async () => {
  await getGameOwnership().shutdown();
  await getPubSub().shutdown();
});
beforeEach(async () => {
  sent = [];
  // Someone left waiting by a failed test would be matched into the next one
  await redis().del(...TIME_CONTROL_BUCKETS.map(RedisKeys.queue));
  vi.spyOn(getPubSub(), "publishToUser").mockImplementation((userId, payload) => {
    sent.push({ userId, payload: payload as { type: string } });
    return Promise.resolve();
  });
  [sam, alex, guest] = [await someone("Sam"), await someone("alex"), await someone("guest_1", true)];
});

describe("friends", () => {
  it("goes from request to friends, and tells both", async () => {
    // Phones capitalise and lowercase as they like
    expect((await call(alex, "post", "/friends/requests", { username: "sam" })).body.status).toBe("requested");
    expect((await lists(sam)).incoming).toEqual([{ id: alex.id, username: "alex" }]);
    expect((await lists(alex)).outgoing).toEqual([{ id: sam.id, username: "Sam" }]);
    expect(typesSentTo(sam)).toEqual(["friends.changed"]);

    expect((await call(sam, "post", `/friends/${alex.id}/accept`)).status).toBe(200);
    await online(sam);
    expect(await lists(alex)).toEqual({
      friends: [{ id: sam.id, username: "Sam", online: true }],
      incoming: [],
      outgoing: [],
    });
    expect((await lists(sam)).friends).toEqual([{ id: alex.id, username: "alex", online: false }]);
  });

  it("makes friends of two people who ask each other at once", async () => {
    await Promise.all([
      call(alex, "post", "/friends/requests", { userId: sam.id }),
      call(sam, "post", "/friends/requests", { userId: alex.id }),
    ]);
    expect((await lists(sam)).friends).toHaveLength(1);
    expect((await lists(alex)).friends).toHaveLength(1);
  });

  it("doesn't let you accept your own request, or repeat it into a friendship", async () => {
    await call(alex, "post", "/friends/requests", { userId: sam.id });
    expect((await call(alex, "post", "/friends/requests", { userId: sam.id })).body.status).toBe("requested");
    expect((await call(alex, "post", `/friends/${sam.id}/accept`)).status).toBe(404);
    expect((await lists(alex)).friends).toHaveLength(0);
  });

  it("ends a friendship for both, whoever leaves", async () => {
    await befriend(alex, sam);
    expect((await call(sam, "delete", `/friends/${alex.id}`)).status).toBe(200);
    expect((await lists(alex)).friends).toHaveLength(0);
    expect((await lists(sam)).friends).toHaveLength(0);
  });

  it("refuses guests, yourself, strangers and the signed out", async () => {
    const add = async (who: Someone, body: object) => (await call(who, "post", "/friends/requests", body)).body.error;
    expect(await add(guest, { userId: sam.id })).toBe("guest_account");
    expect(await add(sam, { username: "guest_1" })).toBe("guest_target");
    expect(await add(sam, { username: "SAM" })).toBe("own_account");
    expect(await add(sam, { username: "nobody" })).toBe("user_not_found");
    expect(await add(sam, { username: "alex", extra: 1 })).toBe("validation_error");
    expect((await request(getTestApp()).get("/friends")).status).toBe(401);
  });

  it("limits how many requests one person can send", async () => {
    let status = 0;
    for (let i = 0; i < 21; i += 1) status = (await call(alex, "post", "/friends/requests", { username: "x" })).status;
    expect(status).toBe(429);
  });
});

describe("online status", () => {
  it("only the instance holding the socket can mark someone offline", async () => {
    const a = new OnlineService(redis(), "a");
    const b = new OnlineService(redis(), "b");
    await a.connected(sam.id);
    await b.connected(sam.id); // moved to another instance; the old one closes after
    await a.disconnected(sam.id);
    expect(await a.isOnline(sam.id)).toBe(true);
    await b.disconnected(sam.id);
    expect(await a.isOnline(sam.id)).toBe(false);
  });
});

describe("rooms", () => {
  const create = async (who: Someone, body: object = {}) =>
    call(who, "post", "/rooms", { timeControl: "blitz", ...body });

  it("starts one unrated game for the two players, guests included", async () => {
    await online(guest);
    const { status, body: room } = await create(guest);
    expect(status).toBe(201);
    // People type codes in lower case
    const joined = await call(sam, "post", `/rooms/${room.code.toLowerCase()}/join`);
    expect(joined.status).toBe(200);

    const saved = JSON.parse((await redis().get(RedisKeys.gameState(joined.body.gameId!)))!) as {
      game?: { rated: boolean };
      rated?: boolean;
    };
    expect((saved.game ?? saved).rated).toBe(false);
    expect(typesSentTo(sam)).toEqual(["queue.matched"]);
    expect(typesSentTo(guest)).toEqual(["queue.matched"]);
    expect((await call(guest, "get", `/rooms/${room.code}`)).body.gameId).toBe(joined.body.gameId);

    // Saved as unrated, and nobody's rating moves
    await getGameService().handleResign(sam.id, joined.body.gameId!);
    await vi.waitFor(async () => {
      const { rows } = await getTestDb().execute<{ rated: boolean }>("SELECT rated FROM games");
      expect(rows).toEqual([{ rated: false }]);
    });
    const { rows } = await getTestDb().execute("SELECT 1 FROM rating_history");
    expect(rows).toHaveLength(0);
  });

  it("gives the seat to one of two people who join at once", async () => {
    await online(sam);
    const { code } = (await create(sam)).body;
    const results = await Promise.all([alex, guest].map((who) => call(who, "post", `/rooms/${code}/join`)));
    expect(results.map(({ status }) => status).sort()).toEqual([200, 409]);
    expect(sent.filter(({ payload }) => payload.type === "queue.matched")).toHaveLength(2);
    // Asking again after a lost answer gives the same game
    const winner = results[0]!.status === 200 ? alex : guest;
    const again = await call(winner, "post", `/rooms/${code}/join`);
    expect(again.body.gameId).toBe(results.find(({ status }) => status === 200)!.body.gameId);
  });

  it("won't start while the host is away, or for the host alone", async () => {
    const { code, hostOnline } = (await create(sam)).body;
    expect(hostOnline).toBe(false);
    expect((await call(alex, "post", `/rooms/${code}/join`)).body.error).toBe("host_away");
    expect((await call(sam, "post", `/rooms/${code}/join`)).body.error).toBe("own_room");
  });

  it("won't take anyone away from a live game, until it ends", async () => {
    await online(sam, alex);
    const first = (await create(sam)).body.code;
    const { gameId } = (await call(alex, "post", `/rooms/${first}/join`)).body;
    expect((await create(sam)).body.error).toBe("in_game");
    await online(guest);
    const second = (await create(guest)).body.code;
    expect((await call(alex, "post", `/rooms/${second}/join`)).body.error).toBe("in_game");
    await getGameService().handleResign(alex.id, gameId!);
    await vi.waitFor(async () => {
      expect((await call(alex, "post", `/rooms/${second}/join`)).status).toBe(200);
    });
    // A host who started playing elsewhere isn't pulled out either
    const third = (await create(sam)).body.code;
    await getGameService().createGame(uuidv4(), { id: sam.id, username: "Sam" }, { id: uuidv4(), username: "x" }, {
      initialMs: 60_000,
      incrementMs: 0,
    });
    const late = await someone("late");
    expect((await call(late, "post", `/rooms/${third}/join`)).body.error).toBe("host_in_game");
  });

  it("won't search for a second game either", async () => {
    await online(sam);
    const { code } = (await create(sam)).body;
    const { gameId } = (await call(alex, "post", `/rooms/${code}/join`)).body;
    const queue = getMatchmakingService();
    await expect(queue.joinQueue(alex.id, "alex", "blitz")).rejects.toThrow("Finish the game");
    await getGameService().handleResign(alex.id, gameId!);
    await queue.joinQueue(alex.id, "alex", "blitz");
    expect((await queue.getQueueStatus("blitz")).count).toBe(1);
  });

  it("frees both players before they hear the result, so New game works at once", async () => {
    await online(sam);
    const { code } = (await create(sam)).body;
    const { gameId } = (await call(alex, "post", `/rooms/${code}/join`)).body;
    const games = getGameService();
    const playing: boolean[] = [];
    const publish = getPubSub().publishGameEvent.bind(getPubSub());
    vi.spyOn(getPubSub(), "publishGameEvent").mockImplementation(async (id, event) => {
      if (event.type === "game.end") {
        playing.push(await games.isPlaying(sam.id), await games.isPlaying(alex.id));
      }
      return publish(id, event);
    });
    await games.handleResign(alex.id, gameId!);
    expect(playing).toEqual([false, false]);
  });

  it("keeps a player in one queue at a time", async () => {
    const queue = getMatchmakingService();
    await queue.joinQueue(alex.id, "alex", "blitz");
    await queue.joinQueue(alex.id, "alex", "rapid");
    expect((await queue.getQueueStatus("blitz")).count).toBe(0);
    expect((await queue.getQueueStatus("rapid")).count).toBe(1);
  });

  it("closes when the host cancels, opens another, or plays elsewhere", async () => {
    await online(sam);
    const first = (await create(sam)).body.code;
    expect((await call(alex, "delete", `/rooms/${first}`)).body.error).toBe("not_host");
    const second = (await create(sam)).body.code;
    expect((await call(alex, "get", `/rooms/${first}`)).status).toBe(404);
    expect((await call(sam, "delete", `/rooms/${second}`)).status).toBe(200);
    expect((await call(alex, "post", `/rooms/${second}/join`)).status).toBe(404);
    const third = (await create(sam)).body.code;
    await getRoomService().closeRoomOf(sam.id);
    expect((await call(alex, "get", `/rooms/${third}`)).status).toBe(404);
    expect((await call(alex, "get", "/rooms/nope")).status).toBe(400);
  });

  it("invites only friends who are online, and passes on a no", async () => {
    expect((await create(sam, { friendId: alex.id })).body.error).toBe("not_friends");
    await befriend(alex, sam);
    expect((await create(sam, { friendId: alex.id })).body.error).toBe("friend_offline");
    await online(alex, sam);
    sent = [];
    const { code } = (await create(sam, { friendId: alex.id })).body;
    expect(typesSentTo(alex)).toEqual(["room.invite"]);
    expect((await call(guest, "post", `/rooms/${code}/decline`)).body.error).toBe("not_invited");
    expect((await call(alex, "post", `/rooms/${code}/decline`)).status).toBe(200);
    expect(typesSentTo(sam)).toEqual(["room.declined"]);
    expect((await call(alex, "get", `/rooms/${code}`)).status).toBe(404);
  });
});

it("treats games saved before unrated games existed as rated", () => {
  const { rated, ...old } = Game.create({
    id: "g",
    white: { id: "w", username: "w" },
    black: { id: "b", username: "b" },
    timeControl: { initialMs: 60_000, incrementMs: 0 },
  }).toSnapshot();
  expect(rated).toBe(true);
  expect(Game.fromSnapshot(old as Parameters<typeof Game.fromSnapshot>[0]).toSnapshot().rated).toBe(true);
});

describe("a finished game that couldn't be saved", () => {
  const start = async (): Promise<string> => {
    const gameId = uuidv4();
    await getGameService().createGame(
      gameId,
      { id: sam.id, username: "Sam" },
      { id: alex.id, username: "alex" },
      { initialMs: 60_000, incrementMs: 0 },
    );
    return gameId;
  };
  const saved = async () =>
    (await getTestDb().execute("SELECT g.id, h.user_id FROM games g JOIN rating_history h ON h.game_id = g.id")).rows;
  /** What the server does every few seconds, once the game's lock has run out. */
  const recover = async (gameId: string): Promise<void> => {
    await redis().del(RedisKeys.gameOwner(gameId));
    await getGameOwnership().recoverOrphaned(async (id) => {
      if (id === gameId) await getGameService().saveIfFinished(id); // not ones left by earlier runs
    });
  };

  it("is saved and rated once the database is back", async () => {
    const gameId = await start();
    vi.spyOn(getDb(), "transaction").mockRejectedValueOnce(new Error("down")).mockRejectedValueOnce(new Error("down"));
    await getGameService().handleResign(alex.id, gameId);
    expect(await saved()).toHaveLength(0);

    await recover(gameId); // still down
    expect(await saved()).toHaveLength(0);
    await recover(gameId);
    expect(await saved()).toHaveLength(2);
    expect(await redis().exists(RedisKeys.gameState(gameId), RedisKeys.gameOwner(gameId))).toBe(0);
  });

  it("isn't tried forever: failing again doesn't put off its expiry", async () => {
    const gameId = await start();
    const down = vi.spyOn(getDb(), "transaction").mockRejectedValue(new Error("never"));
    await getGameService().handleResign(alex.id, gameId);
    await redis().expire(RedisKeys.gameState(gameId), 100);
    await recover(gameId);
    expect(await redis().ttl(RedisKeys.gameState(gameId))).toBeLessThanOrEqual(100);
    down.mockRestore();
    await recover(gameId);
    expect(await saved()).toHaveLength(2);
  });

  it("is told apart from a game still being played", async () => {
    const gameId = await start();
    expect(await getGameService().saveIfFinished(gameId)).toBe(false);
    expect(await getGameService().isPlaying(sam.id)).toBe(true);
    await getGameService().handleResign(alex.id, gameId);
  });
});
