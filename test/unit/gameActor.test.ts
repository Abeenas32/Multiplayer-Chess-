import { afterEach, expect, it, vi } from "vitest";
import type { PubSub } from "../../src/redis/pubsub.js";
import { GameActor } from "../../src/services/gameActor.js";

afterEach(() => vi.useRealTimers());

it("survives a command it couldn't send to the game's owner", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const unhandled = vi.fn(); // in production, one of these stops the server
  process.on("unhandledRejection", unhandled);
  const actor = new GameActor({
    pubsub: {
      onCommand: () => {},
      onReply: () => {},
      getInstanceId: () => "a",
      publishCommand: () => Promise.reject(new Error("Redis is down")),
    } as unknown as PubSub,
  });

  await expect(actor.routeCommand("game", { type: "move", userId: "w", payload: {} })).rejects.toThrow("Redis is down");
  vi.advanceTimersByTime(5_000);
  await new Promise((done) => setImmediate(done));
  process.off("unhandledRejection", unhandled);
  expect(unhandled).not.toHaveBeenCalled();
});
