import { describe, expect, it } from "vitest";
import request from "supertest";
import { createApp } from "../../src/main.js";
import { createLogger } from "../../src/lib/logger.js";
import type { Level } from "pino";

const logger = createLogger({ level: "fatal" as Level });

describe("GET /health", () => {
  it("returns 200 when dependencies are ready", async () => {
    const app = createApp({ logger, checkReady: () => Promise.resolve(true) });
    const response = await request(app).get("/health");
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: "ok" });
  });

  it("returns 503 when a dependency is down", async () => {
    const app = createApp({ logger, checkReady: () => Promise.resolve(false) });
    const response = await request(app).get("/health");
    expect(response.status).toBe(503);
    expect(response.body).toEqual({ status: "unavailable" });
  });

  it("returns 503 when the readiness check throws", async () => {
    const app = createApp({
      logger,
      checkReady: () => Promise.reject(new Error("postgres down")),
    });
    const response = await request(app).get("/health");
    expect(response.status).toBe(503);
    expect(response.body).toEqual({ status: "unavailable" });
  });
});