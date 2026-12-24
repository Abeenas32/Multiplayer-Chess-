/**
 * Game Registry - In-memory cache of active Game instances.
 * Loads from Redis on first access, evicts on game end.
 */
import { Game } from "../domain/game.js";
import { createLogger } from "../lib/logger.js";
import { RedisKeys, GAME_STATE_TTL_SECONDS } from "../redis/keys.js";
import type { Redis } from "ioredis";
import type { GameSnapshot } from "../domain/types.js";

const logger = createLogger();

/**
 * Clock state that survives a process change: remaining times as of
 * `atEpochMs` (wall clock), since monotonic timestamps are per-process.
 */
export interface PersistedClock {
  whiteMs: number;
  blackMs: number;
  turn: "w" | "b";
  atEpochMs: number;
  initialMs: number;
  incrementMs: number;
}

export interface GameRegistryDeps {
  redis: Redis;
}

export class GameRegistry {
  private readonly games = new Map<string, Game>();
  private readonly deps: GameRegistryDeps;

  constructor(deps: GameRegistryDeps) {
    this.deps = deps;
  }

  /** Get a game, loading from Redis if not in memory */
  async get(gameId: string): Promise<Game | null> {
    // Check in-memory cache first
    const cached = this.games.get(gameId);
    if (cached) return cached;

    // Load from Redis
    const snapshot = await this.loadFromRedis(gameId);
    if (!snapshot) return null;

    const game = Game.fromSnapshot(snapshot);
    this.games.set(gameId, game);
    return game;
  }

  /** Get a game that must exist (throws if not found) */
  /**
   * Current state from Redis, never cached. For instances that don't own the
   * game: a cached copy would miss the owner's moves, and would be used as the
   * real game if this instance took over later.
   */
  async peek(gameId: string): Promise<Game | null> {
    const snapshot = await this.loadFromRedis(gameId);
    return snapshot ? Game.fromSnapshot(snapshot) : null;
  }

  async getOrThrow(gameId: string): Promise<Game> {
    const game = await this.get(gameId);
    if (!game) throw new Error(`Game not found: ${gameId}`);
    return game;
  }

  /** Create a new game and cache it */
  create(game: Game): void {
    this.games.set(game.toSnapshot().id, game);
  }

  /** Save game (and optionally its portable clock state) to Redis in one round trip */
  async save(game: Game, clock?: PersistedClock): Promise<void> {
    const snapshot = game.toSnapshot();
    const pipeline = this.deps.redis.pipeline();
    pipeline.set(RedisKeys.gameState(snapshot.id), JSON.stringify(snapshot), "EX", GAME_STATE_TTL_SECONDS);
    if (clock) {
      pipeline.set(RedisKeys.gameClock(snapshot.id), JSON.stringify(clock), "EX", GAME_STATE_TTL_SECONDS);
    }
    await pipeline.exec();
  }

  /** Load the portable clock state written by save() */
  async loadClock(gameId: string): Promise<PersistedClock | null> {
    const data = await this.deps.redis.get(RedisKeys.gameClock(gameId));
    if (!data) return null;
    try {
      return JSON.parse(data) as PersistedClock;
    } catch {
      return null;
    }
  }

  /** Load game from Redis */
  async loadFromRedis(gameId: string): Promise<GameSnapshot | null> {
    const key = RedisKeys.gameState(gameId);
    const data = await this.deps.redis.get(key);
    if (!data) return null;
    try {
      return JSON.parse(data) as GameSnapshot;
    } catch (error) {
      logger.error({ gameId, err: error }, "Failed to parse game snapshot from Redis");
      return null;
    }
  }

  /** Remove game from memory (call after game ends and is persisted) */
  evict(gameId: string): void {
    this.games.delete(gameId);
  }

  /** Check if game is in memory */
  has(gameId: string): boolean {
    return this.games.has(gameId);
  }

  /** Get all cached game IDs */
  getAllGameIds(): string[] {
    return Array.from(this.games.keys());
  }

  /** Clear all games (for shutdown) */
  clear(): void {
    this.games.clear();
  }
}

// Singleton instance
let gameRegistryInstance: GameRegistry | null = null;

export function createGameRegistry(deps: GameRegistryDeps): GameRegistry {
  if (!gameRegistryInstance) {
    gameRegistryInstance = new GameRegistry(deps);
  }
  return gameRegistryInstance;
}

export function getGameRegistry(): GameRegistry {
  if (!gameRegistryInstance) {
    throw new Error("GameRegistry not initialized");
  }
  return gameRegistryInstance;
}