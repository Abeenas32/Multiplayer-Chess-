import request from "supertest";
import { Redis } from "ioredis";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createHttpApp } from "../../src/http/server.js";

const redis = new Redis(process.env.TEST_REDIS_URL ?? "redis://localhost:6379");
const login = (app: ReturnType<typeof createHttpApp>, ip: string) =>
  request(app).post("/auth/login").set("CF-Connecting-IP", ip).send({ username: "nobody", password: "x" });

const clearLimits = async (): Promise<void> => {
  const keys = await redis.keys("*203.0.113.*");
  if (keys.length > 0) await redis.del(...keys);
};
beforeEach(clearLimits);
afterAll(async () => {
  delete process.env.CLIENT_IP_HEADER;
  await clearLimits();
  await redis.quit();
});

describe("CLIENT_IP_HEADER", () => {
  it("limits logins per visitor instead of per proxy", async () => {
    process.env.CLIENT_IP_HEADER = "cf-connecting-ip";
    const app = createHttpApp({ redis });
    for (let i = 0; i < 5; i++) expect((await login(app, "203.0.113.1")).status).not.toBe(429);
    expect((await login(app, "203.0.113.1")).status).toBe(429);
    expect((await login(app, "203.0.113.2")).status).not.toBe(429);
  });
});
