/**
 * Game Registry - In-memory cache of active Game instances.
 * Loads from Redis on first access, evicts on game end.
 */
import { Game } from "../domain/game.js";
import { createLogger } from "../lib/logger.js";
import { RedisKeys, GAME_STATE_TTL_SECONDS } from "../redis/keys.js";
import type { Redis } from "ioredis";
import type { GameSnapshot } from "../domain/types.js";

const logger = createLogger({ level: "info" });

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
  async getOrThrow(gameId: string): Promise<Game> {
    const game = await this.get(gameId);
    if (!game) throw new Error(`Game not found: ${gameId}`);
    return game;
  }

  /** Create a new game and cache it */
  create(game: Game): void {
    this.games.set(game.toSnapshot().id, game);
  }

  /** Save game to Redis */
  async save(game: Game): Promise<void> {
    const snapshot = game.toSnapshot();
    const key = RedisKeys.gameState(snapshot.id);
    await this.deps.redis.set(key, JSON.stringify(snapshot), "EX", GAME_STATE_TTL_SECONDS);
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