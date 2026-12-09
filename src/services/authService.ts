import { Redis } from "ioredis";
import { createUser, getUserByUsername, getUserById } from "../db/repos/userRepo.js";
import { hashPassword, verifyPassword, createAccessToken, createRefreshToken, hashRefreshToken, verifyAccessToken, REFRESH_TOKEN_TTL_SECONDS } from "../lib/crypto.js";
import { RedisKeys } from "../redis/keys.js";
import type { User } from "../db/schema.js";
import { runScript } from "../redis/scripts.js";

// Argon2 hash used to equalize login timing for unknown users; computed once.
let dummyHashPromise: Promise<string> | null = null;
function getDummyHash(): Promise<string> {
  dummyHashPromise ??= hashPassword("timing-equalization-dummy");
  return dummyHashPromise;
}

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
}

export interface AuthServiceDeps {
  redis: Redis;
}

export class AuthService {

  constructor(private readonly deps: AuthServiceDeps) {}

  async registerUser(username: string, password: string): Promise<AuthTokens> {
    const existing = await getUserByUsername(username);
    if (existing) {
      throw new Error("username_taken");
    }

    const passwordHash = await hashPassword(password);
    const user = await createUser({ id: crypto.randomUUID(), username, passwordHash });
    return this.issueTokens(user);
  }

  async loginUser(username: string, password: string): Promise<AuthTokens> {
    const user = await getUserByUsername(username);

    // Constant-time check: always verify password to prevent timing attacks
    // Use a dummy hash if user doesn't exist
    const hashToVerify = user?.passwordHash ?? await getDummyHash();
    const valid = await verifyPassword(password, hashToVerify);

    if (!user || !user.passwordHash || !valid) {
      throw new Error("invalid_credentials");
    }

    // Rotate refresh token on login
    await this.revokeAllUserRefreshTokens(user.id);
    return this.issueTokens(user);
  }

  async createGuest(): Promise<AuthTokens> {
    const username = `guest_${crypto.randomUUID().slice(0, 8)}`;
    const user = await createUser({ id: crypto.randomUUID(), username, passwordHash: null });
    return this.issueTokens(user);
  }

  async refreshAccessToken(refreshToken: string): Promise<AuthTokens> {
    const tokenHash = hashRefreshToken(refreshToken);
    const oldKey = RedisKeys.refreshToken(tokenHash);

    // First, get the userId to construct the user refresh key
    const userId = await this.deps.redis.get(oldKey);
    if (!userId) {
      throw new Error("invalid_refresh_token");
    }

    const newRefreshToken = createRefreshToken();
    const newTokenHash = hashRefreshToken(newRefreshToken);
    const newKey = RedisKeys.refreshToken(newTokenHash);
    const userRefreshSetKey = RedisKeys.userRefreshTokens(userId);

    // Atomic rotation using Lua script via EVALSHA
    // KEYS: [oldKey, userRefreshSetKey, newKey]
    // ARGV: [newTokenHash, userId, TTL]
    const result = await runScript<[number, string] | null>(
      this.deps.redis,
      "rotateRefresh",
      [oldKey, userRefreshSetKey, newKey],
      [newTokenHash, userId, REFRESH_TOKEN_TTL_SECONDS],
    );

    if (!result || Number(result[0]) !== 1) {
      const errorMsg = result?.[1] ?? "rotation_failed";
      throw new Error(errorMsg);
    }

    const user = await getUserById(userId);
    if (!user) {
      throw new Error("user_not_found");
    }

    const accessToken = await createAccessToken(user.id);
    return { accessToken, refreshToken: newRefreshToken };
  }

  async logout(refreshToken: string): Promise<void> {
    const tokenHash = hashRefreshToken(refreshToken);
    const key = RedisKeys.refreshToken(tokenHash);

    // Find the user ID first to clean up the user's refresh token set
    const userId = await this.deps.redis.get(key);
    await this.deps.redis.del(key);
    if (userId) {
      await this.deps.redis.srem(RedisKeys.userRefreshTokens(userId), key);
    }
  }

  async verifyAccessToken(token: string): Promise<{ userId: string } | null> {
    return verifyAccessToken(token);
  }

  async revokeAllUserRefreshTokens(userId: string): Promise<void> {
    // Use Redis set for O(1) revocation
    const keys = await this.deps.redis.smembers(RedisKeys.userRefreshTokens(userId));

    if (keys.length > 0) {
      await Promise.all(keys.map((key) => this.deps.redis.del(key)));
    }
    await this.deps.redis.del(RedisKeys.userRefreshTokens(userId));
  }

  private async issueTokens(user: User): Promise<AuthTokens> {
    const accessToken = await createAccessToken(user.id);
    const refreshToken = createRefreshToken();
    const tokenHash = hashRefreshToken(refreshToken);
    const key = RedisKeys.refreshToken(tokenHash);

    await this.deps.redis.set(key, user.id, "EX", REFRESH_TOKEN_TTL_SECONDS);
    await this.deps.redis.sadd(RedisKeys.userRefreshTokens(user.id), key);

    return { accessToken, refreshToken };
  }
}