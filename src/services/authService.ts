import { Redis } from "ioredis";
import { createUser, getUserByUsername, getUserById } from "../db/repos/userRepo.js";
import { hashPassword, verifyPassword, createAccessToken, createRefreshToken, hashRefreshToken, verifyAccessToken, REFRESH_TOKEN_TTL_SECONDS, REFRESH_KEY_PREFIX } from "../lib/crypto.js";
import type { User } from "../db/schema.js";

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
    const hashToVerify = user?.passwordHash ?? await hashPassword("dummy");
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
    const key = `${REFRESH_KEY_PREFIX}${tokenHash}`;

    const userId = await this.deps.redis.get(key);
    if (!userId) {
      throw new Error("invalid_refresh_token");
    }

    // Rotation: delete old token, issue new pair
    await this.deps.redis.del(key);
    await this.deps.redis.srem(`user:refresh:${userId}`, key);

    const user = await getUserById(userId);
    if (!user) {
      throw new Error("user_not_found");
    }

    return this.issueTokens(user);
  }

  async logout(refreshToken: string): Promise<void> {
    const tokenHash = hashRefreshToken(refreshToken);
    const key = `${REFRESH_KEY_PREFIX}${tokenHash}`;

    // Find the user ID first to clean up the user's refresh token set
    const userId = await this.deps.redis.get(key);
    await this.deps.redis.del(key);
    if (userId) {
      await this.deps.redis.srem(`user:refresh:${userId}`, key);
    }
  }

  async verifyAccessToken(token: string): Promise<{ userId: string } | null> {
    return verifyAccessToken(token);
  }

  async revokeAllUserRefreshTokens(userId: string): Promise<void> {
    // Use Redis set for O(1) revocation
    const userRefreshKey = `user:refresh:${userId}`;
    const keys = await this.deps.redis.smembers(userRefreshKey);

    if (keys.length > 0) {
      await Promise.all(keys.map((key) => this.deps.redis.del(key)));
    }
    await this.deps.redis.del(userRefreshKey);
  }

  private async issueTokens(user: User): Promise<AuthTokens> {
    const accessToken = await createAccessToken(user.id);
    const refreshToken = createRefreshToken();
    const tokenHash = hashRefreshToken(refreshToken);
    const key = `${REFRESH_KEY_PREFIX}${tokenHash}`;

    await this.deps.redis.set(key, user.id, "EX", REFRESH_TOKEN_TTL_SECONDS);
    await this.deps.redis.sadd(`user:refresh:${user.id}`, key);

    return { accessToken, refreshToken };
  }
}