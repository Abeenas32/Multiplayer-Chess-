import { describe, expect, it } from "vitest";
import { createLogger } from "../../src/lib/logger.js";
import type { Level } from "pino";

describe("createLogger", () => {
  it("uses the requested level", () => {
    const logger = createLogger({ level: "fatal" as Level, name: "test" });
    expect(logger.level).toBe("fatal");
  });

  it("defaults to info", () => {
    const logger = createLogger();
    expect(logger.level).toBe("info");
  });
});
