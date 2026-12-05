import { describe, expect, it } from "vitest";
import { loadEnv } from "../../src/config/env.js";

const valid = {
  DATABASE_URL: "postgres://chess:chess@localhost:5432/chess",
  REDIS_URL: "redis://localhost:6379",
  JWT_PRIVATE_KEY: "-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQD...\n-----END PRIVATE KEY-----",
  JWT_PUBLIC_KEY: "-----BEGIN PUBLIC KEY-----\nMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA...\n-----END PUBLIC KEY-----",
};

describe("loadEnv", () => {
  it("applies defaults for optional keys", () => {
    const env = loadEnv(valid);
    expect(env.NODE_ENV).toBe("development");
    expect(env.HOST).toBe("0.0.0.0");
    expect(env.PORT).toBe(3000);
    expect(env.LOG_LEVEL).toBe("info");
    expect(env.DATABASE_URL).toBe(valid.DATABASE_URL);
    expect(env.REDIS_URL).toBe(valid.REDIS_URL);
  });

  it("coerces a numeric port and keeps explicit values", () => {
    const env = loadEnv({
      ...valid,
      NODE_ENV: "test",
      HOST: "127.0.0.1",
      PORT: "4000",
      LOG_LEVEL: "silent",
    });
    expect(env).toMatchObject({
      NODE_ENV: "test",
      HOST: "127.0.0.1",
      PORT: 4000,
      LOG_LEVEL: "silent",
    });
  });

  it("ignores unknown environment keys", () => {
    const env = loadEnv({ ...valid, PATH: "/usr/bin", UNRELATED: "x" });
    expect(env.DATABASE_URL).toBe(valid.DATABASE_URL);
  });

  it("rejects a missing database url", () => {
    expect(() => loadEnv({ REDIS_URL: valid.REDIS_URL, JWT_PRIVATE_KEY: valid.JWT_PRIVATE_KEY, JWT_PUBLIC_KEY: valid.JWT_PUBLIC_KEY })).toThrow(/DATABASE_URL/);
  });

  it("rejects a missing redis url", () => {
    expect(() => loadEnv({ DATABASE_URL: valid.DATABASE_URL, JWT_PRIVATE_KEY: valid.JWT_PRIVATE_KEY, JWT_PUBLIC_KEY: valid.JWT_PUBLIC_KEY })).toThrow(/REDIS_URL/);
  });

  it("rejects an invalid port", () => {
    expect(() => loadEnv({ ...valid, PORT: "nope" })).toThrow(/PORT/);
  });

  it("rejects an invalid log level", () => {
    expect(() => loadEnv({ ...valid, LOG_LEVEL: "loud" })).toThrow(/LOG_LEVEL/);
  });

  it("rejects missing jwt private key", () => {
    expect(() => loadEnv({ ...valid, JWT_PRIVATE_KEY: undefined })).toThrow(/JWT_PRIVATE_KEY/);
  });

  it("rejects missing jwt public key", () => {
    expect(() => loadEnv({ ...valid, JWT_PUBLIC_KEY: undefined })).toThrow(/JWT_PUBLIC_KEY/);
  });
});
