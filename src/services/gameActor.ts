/**
 * Game Actor - Sequential per-game command queue.
 * Ensures single writer per game (architectural invariant).
 * Supports horizontal scaling via command routing to game owner instance.
 */

import { v4 as uuidv4 } from "uuid";
import type { PubSub, GameCommand } from "../redis/pubsub.js";
import type { GameOwnership } from "./gameOwnership.js";
import { createLogger } from "../lib/logger.js";

const logger = createLogger({ level: "info" });

interface Command<T> {
  execute: () => Promise<T>;
  resolve: (value: T) => void;
  reject: (error: Error) => void;
}

type AnyCommand = Command<unknown>;

export interface GameActorDeps {
  ownership?: GameOwnership;
  pubsub?: PubSub;
}

export class GameActor {
  private readonly queues = new Map<string, AnyCommand[]>();
  private readonly processing = new Set<string>();
  private readonly ownership?: GameOwnership;
  private readonly pubsub?: PubSub;
  private readonly pendingCommands = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

  constructor(deps: GameActorDeps = {}) {
    this.ownership = deps.ownership;
    this.pubsub = deps.pubsub;

    // Subscribe to commands if pubsub is available
    if (this.pubsub) {
      this.pubsub.onCommand(this.handleRemoteCommand.bind(this));
    }
  }

  /** Enqueue a command for a game, returns promise that resolves with result */
  async enqueue<T>(gameId: string, execute: () => Promise<T>): Promise<T> {
    // Check if we own this game
    const isOwner = this.ownership ? await this.ownership.isOwner(gameId) : true;

    if (!isOwner) {
      // Route to owner instance via pub/sub
      return this.routeToOwner<T>(gameId, execute);
    }

    // Local processing (owner instance)
    return this.enqueueLocal<T>(gameId, execute);
  }

  /** Enqueue command for local processing */
  private enqueueLocal<T>(gameId: string, execute: () => Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      const queue = this.queues.get(gameId) ?? [];
      queue.push({ execute, resolve, reject } as AnyCommand);
      this.queues.set(gameId, queue);
      void this.processQueue(gameId);
    });
  }

  /** Route command to game owner instance - deprecated, use routeCommand */
  private routeToOwner<T>(_gameId: string, _execute: () => Promise<T>): Promise<T> {
    return Promise.reject(new Error("routeToOwner deprecated - use routeCommand with structured command"));
  }

  /**
   * Route a structured command to the owner instance.
   * Used by gameService for move, resign, draw, etc.
   */
  async routeCommand<T>(gameId: string, command: Omit<GameCommand, "gameId" | "commandId">): Promise<T> {
    if (!this.pubsub) {
      throw new Error("PubSub not available for command routing");
    }

    const commandId = uuidv4();
    const fullCommand: GameCommand = {
      ...command,
      gameId,
      commandId,
    };

    // Wait for response from owner
    return new Promise<T>((resolve, reject) => {
      this.pendingCommands.set(commandId, { resolve: resolve as (v: unknown) => void, reject });
      void this.pubsub!.publishCommand(gameId, fullCommand);
    });
  }

  /** Handle incoming command from another instance */
  private async handleRemoteCommand(command: GameCommand): Promise<void> {
    const { commandId, gameId } = command;

    // Execute locally (we are the owner)
    // The actual execution is handled by gameService via the command type
    // This is a placeholder - real implementation would dispatch to gameService
    logger.debug({ gameId, commandId, type: command.type }, "Received remote command");

    // For now, we just acknowledge - the actual handler is in gameService
    // The response should be sent back via a response channel
    await Promise.resolve();
  }

  /** Process the queue for a game */
  private async processQueue(gameId: string): Promise<void> {
    if (this.processing.has(gameId)) return;
    this.processing.add(gameId);

    const queue = this.queues.get(gameId);
    if (!queue) {
      this.processing.delete(gameId);
      return;
    }

    while (queue.length > 0) {
      const command = queue.shift()!;
      try {
        const result = await command.execute();
        command.resolve(result);
      } catch (error) {
        command.reject(error instanceof Error ? error : new Error(String(error)));
      }
    }

    this.queues.delete(gameId);
    this.processing.delete(gameId);
  }

  /** Get queue length for a game (for debugging) */
  getQueueLength(gameId: string): number {
    const queue = this.queues.get(gameId);
    return queue?.length ?? 0;
  }

  /** Check if a game is currently processing */
  isProcessing(gameId: string): boolean {
    return this.processing.has(gameId);
  }

  /** Clear all queues (for shutdown) */
  clear(): void {
    for (const [_gameId, queue] of this.queues) {
      for (const command of queue) {
        command.reject(new Error("GameActor shutting down"));
      }
    }
    this.queues.clear();
    this.processing.clear();
    this.pendingCommands.clear();
  }
}

// Singleton instance
let gameActorInstance: GameActor | null = null;

export function createGameActor(deps?: GameActorDeps): GameActor {
  if (!gameActorInstance) {
    gameActorInstance = new GameActor(deps);
  }
  return gameActorInstance;
}

export function getGameActor(): GameActor {
  if (!gameActorInstance) {
    throw new Error("GameActor not initialized");
  }
  return gameActorInstance;
}