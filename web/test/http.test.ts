import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchGame, login, shouldRetry } from "../src/lib/api";
import { errorText } from "../src/lib/http";
import { getAccessToken, setSession } from "../src/lib/session";

/** A server that accepts the request and never answers. */
const hang = (_url: string, init?: RequestInit) =>
  new Promise<Response>((_, reject) => {
    init?.signal?.addEventListener("abort", () => reject(init.signal!.reason as Error));
  });

describe("a server that never answers", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(hang));
    // The real one runs on a clock that fake timers can't move
    vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
      const controller = new AbortController();
      setTimeout(() => controller.abort(new DOMException("Timed out", "TimeoutError")), ms);
      return controller.signal;
    });
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    setSession(null);
  });

  const failure = async (run: Promise<unknown>): Promise<Error> => {
    let error = new Error("still waiting");
    run.catch((reason: Error) => (error = reason));
    await vi.advanceTimersByTimeAsync(60_000);
    return error;
  };

  it("fails after a minute with a readable message, and isn't tried again", async () => {
    for (const run of [() => login("sam", "password"), () => fetchGame("id")]) {
      const error = await failure(run());
      expect(error.name).toBe("TimeoutError");
      expect(errorText(error)).toMatch("Can't reach the game server");
      expect(shouldRetry(0, error)).toBe(false);
    }
  });

  it("doesn't hold up every tab while refreshing a session", async () => {
    setSession({ accessToken: "old", refreshToken: "r" });
    expect((await failure(getAccessToken())).name).toBe("TimeoutError");
  });
});
