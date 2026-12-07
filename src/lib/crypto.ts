import argon2 from "argon2";
import { SignJWT, jwtVerify, type JWTPayload } from "jose";
import { createPrivateKey, createPublicKey, randomBytes } from "node:crypto";
import { createHash } from "node:crypto";
import { loadEnv } from "../config/env.js";

let cachedPrivateKey: ReturnType<typeof createPrivateKey> | null = null;
let cachedPublicKey: ReturnType<typeof createPublicKey> | null = null;

function getKeys(): { privateKey: ReturnType<typeof createPrivateKey>; publicKey: ReturnType<typeof createPublicKey> } {
  if (cachedPrivateKey && cachedPublicKey) {
    return { privateKey: cachedPrivateKey, publicKey: cachedPublicKey };
  }

  const env = loadEnv();

  // Handle keys that may have literal \n escape sequences instead of actual newlines
  const privateKeyPem = env.JWT_PRIVATE_KEY.replace(/\\n/g, "\n");
  const publicKeyPem = env.JWT_PUBLIC_KEY.replace(/\\n/g, "\n");

  if (!privateKeyPem || !publicKeyPem) {
    throw new Error("JWT_PRIVATE_KEY and JWT_PUBLIC_KEY must be set in environment");
  }

  cachedPrivateKey = createPrivateKey(privateKeyPem);
  cachedPublicKey = createPublicKey(publicKeyPem);

  return { privateKey: cachedPrivateKey, publicKey: cachedPublicKey };
}

export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, {
    type: argon2.argon2id,
    memoryCost: 2 ** 16, // 64 MB
    timeCost: 3,
    parallelism: 1,
  });
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, password);
  } catch {
    return false;
  }
}

export async function createAccessToken(userId: string): Promise<string> {
  const { privateKey } = getKeys();
  const now = Math.floor(Date.now() / 1000);
  const payload: JWTPayload = {
    sub: userId,
    iat: now,
    exp: now + 15 * 60, // 15 minutes
  };

  return new SignJWT(payload)
    .setProtectedHeader({ alg: "RS256" })
    .sign(privateKey);
}

export function createRefreshToken(): string {
  return randomBytes(32).toString("hex");
}

export function hashRefreshToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export async function verifyAccessToken(token: string): Promise<{ userId: string } | null> {
  try {
    const { publicKey } = getKeys();
    const { payload } = await jwtVerify(token, publicKey, {
      algorithms: ["RS256"],
    });
    return { userId: payload.sub as string };
  } catch {
    return null;
  }
}

export const REFRESH_TOKEN_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days
export const REFRESH_KEY_PREFIX = "refresh:";