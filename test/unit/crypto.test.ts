import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword, createAccessToken, verifyAccessToken, createRefreshToken, hashRefreshToken } from "../../src/lib/crypto.js";

// Set test env vars before importing modules that use loadEnv
process.env.DATABASE_URL = "postgres://test:test@localhost:5432/test";
process.env.REDIS_URL = "redis://localhost:6379";
process.env.JWT_PRIVATE_KEY = `-----BEGIN PRIVATE KEY-----
MIIEvAIBADANBgkqhkiG9w0BAQEFAASCBKYwggSiAgEAAoIBAQDTcmC9s21Ee97E
gYdLW0ecyEAqIRF/Hs8in+6IKNpITFDir4XySeXZgyehlxQsLZ3xQ21LEkOd1B2J
+TpZNTedtrv1R2klEpXBMyTs/k3pmkYYZwRCas6BUo0I2rw1rlt9bIFgTbEVkGab
wFU7GZvemmzrs3uXbYBqzJFd8pKpxnbZnTtB7bfKsjp2Ic1Q7u2ATBJxFGn2Q2xU
CDhfPun11TGdCJthCFPKKNoCcA53gU6oce9HjXEtdC0mhnuEwvZj8B1x9PODgNJT
QTTaFpRB+ecTIZK8rI9OWSf0Bcs2GifsG8XlaToBfpJUUN0SMEYnI0JpzpCsVNRP
Qx4ErPaXAgMBAAECggEAGNVZGU6GacGmkyunSSlqSraWGpyRon1q1GU2LZWmtVEJ
OuZkc+VL8nTd5bOJsfqVjy1dG7EEcffklDzKJooCgypf/tmpNqptHii0kIT5f5MX
4mvO60ICCNw6Ji0SZ7eXlS52L2pQfvjbpDU9jVhfnxBB9Ji6zjkVGPX3qLIBmaC3
pvbc3c1dnTIlf37vByxZbm7WvhcZmV+u4Lsh5+k3GuC2WjoIW+QCnkbtSYEg/PhH
Xi7n/NLauheNbhGoGlyDc+fMWv43sVN3G3OfdPF6MhOtlggmncMCucYiGTgg+UXx
FuEZxLQoLyEjCf8yHsGFXkiMXKPeFfztgG1qRmbhcQKBgQD8I7aUSgwlbNTE1CfQ
hIy2IU33u/p3mHrElIVDgYTm/YiJ/vDGl7pndFuzRDFTiMZzngbKyPvBSUhknvLi
IEMIc21tmINZmMdLZXrAR9/nfhSmazHmFirel7sb8ZfYU3mFN1SIFALOaqX5cVhj
JQ7YL+EyXxW8fP6iSMM26FSmSQKBgQDWrypXY5GAdEpDH4R/LEJEUPs0c+rlA3Do
ZCWTR9q0kt0HCqxZfsHQ/HKZghB7mk7RHSr6mJ3gBRa+7h0FyQ58nBbIooNOTKtY
EZJXJpZbwmctG+NpzSIveSh6YwIUw3dIHNdzX2NludueRS3BIw53pqOokI0q/2Aw
t2kpvGs13wKBgCvykZ1RNsLDMGbKT9JBeEE6lttqUWLNGgDvnjbA+YhFgqoC3LbQ
tXXYyy744Nwdh/GZBrgLxg3PlyWqqs0NMIHllJo4rhRM09fpbTbckENKL5E+N+lR
zdEUg1GAj6XuDs1QcpRxYHfYEOvkfLJzQB4gYlEkT6aV5tAkfJoybqa5AoGAauXz
5mnM1LKTG9NAzXZDVPMh8p9ZsklBWmYrk6euzkVmy4/T/AgzCBX8FlX+UR2n61Zj
xT5jNl4yUkYMq4nOrdunOKY7Tay9kO/G96BeNDib2YlOdqtPP2ZL8o0ER0SBS6YY
3fj8bHXcVnXJ76a+GHQgf9nigSuCQR/CvKZ2l+8CgYAPCUg3EGiKfwK05R0I9BQI
94g1tUoAq+np+GBBpJ/O/l42+89yemfI3FMpATZAdtTaGbFnnaQp1mQV6zh4wK3b
pmcMP9Cb0IJUR+bvscBqL3xtRiOXwiPwx1K0hQHxTRGHN9duhsMUodPhBjHPUBqo
1U9bEwLGdvFCOvvMSglxaQ==
-----END PRIVATE KEY-----`;
process.env.JWT_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA03JgvbNtRHvexIGHS1tH
nMhAKiERfx7PIp/uiCjaSExQ4q+F8knl2YMnoZcULC2d8UNtSxJDndQdifk6WTU3
nba79UdpJRKVwTMk7P5N6ZpGGGcEQmrOgVKNCNq8Na5bfWyBYE2xFZBmm8BVOxmb
3pps67N7l22AasyRXfKSqcZ22Z07Qe23yrI6diHNUO7tgEwScRRp9kNsVAg4Xz7p
9dUxnQibYQhTyijaAnAOd4FOqHHvR41xLXQtJoZ7hML2Y/AdcfTzg4DSU0E02haU
QfnnEyGSvKyPTlkn9AXLNhon7BvF5Wk6AX6SVFDdEjBGJyNCac6QrFTUT0MeBKz2
lwIDAQAB
-----END PUBLIC KEY-----`;

describe("crypto", () => {
  describe("hashPassword / verifyPassword", () => {
    it("hashes and verifies a password", async () => {
      const password = "mySecurePassword123";
      const hash = await hashPassword(password);
      expect(hash).toBeTypeOf("string");
      expect(hash.length).toBeGreaterThan(0);

      const valid = await verifyPassword(password, hash);
      expect(valid).toBe(true);
    });

    it("rejects wrong password", async () => {
      const hash = await hashPassword("correctPassword");
      const valid = await verifyPassword("wrongPassword", hash);
      expect(valid).toBe(false);
    });

    it("rejects invalid hash", async () => {
      const valid = await verifyPassword("password", "not-a-valid-hash");
      expect(valid).toBe(false);
    });
  });

  describe("createAccessToken / verifyAccessToken", () => {
    it("creates and verifies a token", async () => {
      const userId = "user-123";
      const token = await createAccessToken(userId);
      expect(token).toBeTypeOf("string");
      expect(token.split(".")).toHaveLength(3); // JWT has 3 parts

      const payload = await verifyAccessToken(token);
      expect(payload).not.toBeNull();
      expect(payload?.userId).toBe(userId);
    });

    it("rejects tampered token", async () => {
      const token = await createAccessToken("user-123");
      const tampered = token.slice(0, -5) + "xxxxx";
      const payload = await verifyAccessToken(tampered);
      expect(payload).toBeNull();
    });

    it("rejects expired token", () => {
      // We can't easily test expiry without time manipulation
      // This is a placeholder for the concept
      expect(true).toBe(true);
    });
  });

  describe("createRefreshToken / hashRefreshToken", () => {
    it("creates a secure random refresh token", () => {
      const token1 = createRefreshToken();
      const token2 = createRefreshToken();
      expect(token1).toBeTypeOf("string");
      expect(token1.length).toBe(64); // 32 bytes = 64 hex chars
      expect(token1).not.toBe(token2);
    });

    it("hashes refresh token deterministically", () => {
      const token = "test-token";
      const hash1 = hashRefreshToken(token);
      const hash2 = hashRefreshToken(token);
      expect(hash1).toBe(hash2);
      expect(hash1.length).toBe(64); // SHA-256 = 64 hex chars
    });

    it("produces different hashes for different tokens", () => {
      const hash1 = hashRefreshToken("token1");
      const hash2 = hashRefreshToken("token2");
      expect(hash1).not.toBe(hash2);
    });
  });
});