import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reloadOnStalePage } from "../src/lib/stalePage";

const fail = () => {
  const event = new Event("vite:preloadError", { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

describe("a page file that is gone after an update", () => {
  const reload = vi.fn();
  let stop: () => void;
  beforeEach(() => {
    vi.useFakeTimers();
    sessionStorage.clear();
    reload.mockClear();
    stop = reloadOnStalePage(reload);
  });
  afterEach(() => {
    stop();
    vi.useRealTimers();
  });

  it("reloads once, then lets the error show", () => {
    expect(fail()).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);
    expect(fail()).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("reloads again for a later update", () => {
    fail();
    vi.advanceTimersByTime(60_001);
    expect(fail()).toBe(true);
    expect(reload).toHaveBeenCalledTimes(2);
  });
});
