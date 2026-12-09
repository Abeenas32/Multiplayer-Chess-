/**
 * Lua script runner.
 *
 * Scripts are read once from `src/redis/lua` (or `dist/redis/lua` after build),
 * their SHA1 is computed locally, and they are executed with EVALSHA. On a
 * NOSCRIPT reply (fresh Redis, restart, SCRIPT FLUSH) we fall back to EVAL,
 * which also caches the script server-side for the next call.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Redis } from "ioredis";

const LUA_DIR = join(dirname(fileURLToPath(import.meta.url)), "lua");

export type ScriptName =
  | "claimOwnership"
  | "renewOwnership"
  | "releaseOwnership"
  | "matchPair"
  | "rateLimit"
  | "rotateRefresh";

interface LoadedScript {
  lua: string;
  sha: string;
}

const loaded = new Map<ScriptName, LoadedScript>();

function load(name: ScriptName): LoadedScript {
  let script = loaded.get(name);
  if (!script) {
    const lua = readFileSync(join(LUA_DIR, `${name}.lua`), "utf8");
    script = { lua, sha: createHash("sha1").update(lua).digest("hex") };
    loaded.set(name, script);
  }
  return script;
}

export async function runScript<T>(
  redis: Redis,
  name: ScriptName,
  keys: readonly string[],
  args: readonly (string | number)[],
): Promise<T> {
  const { lua, sha } = load(name);
  try {
    return (await redis.evalsha(sha, keys.length, ...keys, ...args)) as T;
  } catch (error) {
    if (error instanceof Error && error.message.startsWith("NOSCRIPT")) {
      return (await redis.eval(lua, keys.length, ...keys, ...args)) as T;
    }
    throw error;
  }
}
