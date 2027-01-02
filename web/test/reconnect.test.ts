import { afterEach, describe, expect, it, vi } from "vitest";
import { reconnectDelay } from "../src/lib/reconnect";

const delays = (random: number) => {
  vi.spyOn(Math, "random").mockReturnValue(random);
  return [1, 2, 3, 4, 5, 50].map(reconnectDelay);
};
afterEach(() => vi.restoreAllMocks());

describe("reconnectDelay", () => {
  it("waits longer each time, up to 8 seconds", () => {
    expect(delays(1)).toEqual([1_000, 2_000, 4_000, 8_000, 8_000, 8_000]);
  });

  it("spreads players out, so a restarted server isn't hit by all at once", () => {
    expect(delays(0)).toEqual([500, 1_000, 2_000, 4_000, 4_000, 4_000]);
  });
});
