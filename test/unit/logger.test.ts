import { afterEach, describe, expect, it } from "vitest";
import { createLogger } from "../../src/lib/logger.js";
import type { Level } from "pino";

describe("createLogger", () => {
  const original = process.env.LOG_LEVEL;
  afterEach(() => {
    if (original === undefined) delete process.env.LOG_LEVEL;
    else process.env.LOG_LEVEL = original;
  });

  it("uses the requested level", () => {
    const logger = createLogger({ level: "fatal" as Level, name: "test" });
    expect(logger.level).toBe("fatal");
  });

  it("defaults to info", () => {
    delete process.env.LOG_LEVEL;
    const logger = createLogger();
    expect(logger.level).toBe("info");
  });

  it("follows LOG_LEVEL when no level is requested", () => {
    process.env.LOG_LEVEL = "debug";
    expect(createLogger().level).toBe("debug");
  });

  it("shares one root logger across calls", () => {
    const a = createLogger();
    const b = createLogger();
    expect(a).not.toBe(b);
    expect(Object.getPrototypeOf(a)).toBe(Object.getPrototypeOf(b));
  });
});
