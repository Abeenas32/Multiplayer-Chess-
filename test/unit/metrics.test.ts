import express from "express";
import request from "supertest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { metricsHandler } from "../../src/http/plugins/metrics.js";

const app = express().get("/metrics", (req, res) => void metricsHandler(req, res));
const status = async (authorization = "") =>
  (await request(app).get("/metrics").set("Authorization", authorization)).status;

afterEach(() => vi.unstubAllEnvs());

describe("GET /metrics", () => {
  it("is open in development and off in production", async () => {
    vi.stubEnv("METRICS_TOKEN", "");
    vi.stubEnv("NODE_ENV", "development");
    expect(await status()).toBe(200);
    vi.stubEnv("NODE_ENV", "production");
    expect(await status()).toBe(404);
  });

  it("needs the exact token once one is set", async () => {
    vi.stubEnv("METRICS_TOKEN", "a-long-enough-token");
    expect(await status()).toBe(404);
    expect(await status("Bearer wrong")).toBe(404);
    expect(await status("Bearer a-long-enough-token")).toBe(200);
  });
});
