import { Redis } from "ioredis";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Game } from "../../src/domain/game.js";
import { GameOwnership } from "../../src/services/gameOwnership.js";
import { GameRegistry } from "../../src/services/gameRegistry.js";
import { RedisKeys } from "../../src/redis/keys.js";

const redis = new Redis(process.env.TEST_REDIS_URL ?? process.env.REDIS_URL ?? "redis://localhost:6379");
const gameId = "takeover-test";

const cleanUp = () => redis.del(RedisKeys.gameState(gameId), RedisKeys.gameOwner(gameId));
beforeEach(cleanUp);
afterEach(async () => {
  vi.useRealTimers();
  await cleanUp();
});
afterAll(() => redis.quit());

describe("games shared by several instances", () => {
  it("shows a non-owner the owner's latest move, and keeps no stale copy", async () => {
    const owner = new GameRegistry({ redis });
    const other = new GameRegistry({ redis });
    const game = Game.create({
      id: gameId,
      white: { id: "w", username: "white" },
      black: { id: "b", username: "black" },
      timeControl: { initialMs: 60_000, incrementMs: 0 },
    });
    owner.create(game);
    await owner.save(game);
    expect((await other.peek(gameId))?.toSnapshot().ply).toBe(0);

    game.applyMove({ userId: "w", move: "e2e4", ply: 0 });
    await owner.save(game);

    expect((await other.peek(gameId))?.toSnapshot().ply).toBe(1);
    // What the other instance loads if it takes the game over
    expect((await other.get(gameId))?.toSnapshot().ply).toBe(1);
  });

  it("lets a peer claim a game as soon as its owner has shut down", async () => {
    const a = new GameOwnership({ redis, instanceId: "a" });
    const b = new GameOwnership({ redis, instanceId: "b" });
    expect(await a.claim(gameId)).toBe(true);
    a.startRenewal(gameId);
    expect(await b.claim(gameId)).toBe(false);
    await a.shutdown();
    expect(await b.claim(gameId)).toBe(true);
  });

  it("reports a game it lost to another instance", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const a = new GameOwnership({ redis, instanceId: "a" });
    const lost = vi.fn();
    a.onLost(lost);
    await a.claim(gameId);
    a.startRenewal(gameId);
    await redis.set(RedisKeys.gameOwner(gameId), "b");
    vi.advanceTimersByTime(10_000);
    await vi.waitFor(() => expect(lost).toHaveBeenCalledWith(gameId));
    expect(a.isOwnedLocally(gameId)).toBe(false);
  });

  it("keeps a game when Redis is away for a moment", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    const a = new GameOwnership({ redis, instanceId: "a" });
    const lost = vi.fn();
    a.onLost(lost);
    await a.claim(gameId);
    a.startRenewal(gameId);
    const evalsha = vi.spyOn(redis, "evalsha").mockRejectedValueOnce(new Error("Redis is down"));
    vi.advanceTimersByTime(10_000);
    await vi.waitFor(() => expect(evalsha).toHaveBeenCalled());
    await new Promise((done) => setImmediate(done));
    expect(lost).not.toHaveBeenCalled();
    expect(a.isOwnedLocally(gameId)).toBe(true);
    evalsha.mockRestore();
    a.stopRenewal(gameId);
  });
});
