/**
 * Game Actor - Sequential per-game command queue.
 * Ensures single writer per game (architectural invariant).
 * Supports horizontal scaling via command routing to game owner instance.
 */

import { v4 as uuidv4 } from "uuid";
import type { PubSub, GameCommand, CommandReply } from "../redis/pubsub.js";
import type { GameOwnership } from "./gameOwnership.js";
import { getGameService } from "./gameService.js";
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
  private readonly pendingCommands = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void; gameId: string; timeout: NodeJS.Timeout }>();

  constructor(deps: GameActorDeps = {}) {
    this.ownership = deps.ownership;
    this.pubsub = deps.pubsub;

    // Subscribe to commands if pubsub is available
    if (this.pubsub) {
      this.pubsub.onCommand(this.handleRemoteCommand.bind(this));
      this.pubsub.onReply(this.handleReply.bind(this));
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

    // Subscribe to reply channel before sending command
    await this.pubsub.subscribeToReply(gameId, commandId);

    // Wait for response from owner with timeout
    return new Promise<T>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pendingCommands.delete(commandId);
        if (this.pubsub) {
          void this.pubsub.unsubscribeFromReply(gameId, commandId);
        }
        reject(new Error("Command timeout - owner did not respond"));
      }, 5000); // 5 second timeout
      timeout.unref();

      this.pendingCommands.set(commandId, {
        resolve: resolve as (v: unknown) => void,
        reject,
        gameId,
        timeout
      });
      void this.pubsub!.publishCommand(gameId, fullCommand);
    });
  }

  /** Handle incoming command reply from owner instance */
  private async handleReply(reply: CommandReply): Promise<void> {
    const { commandId, success, result, error } = reply;
    const pending = this.pendingCommands.get(commandId);

    if (!pending) {
      logger.warn({ commandId }, "Received reply for unknown command");
      return;
    }

    this.pendingCommands.delete(commandId);
    clearTimeout(pending.timeout);

    // Unsubscribe from reply channel
    if (this.pubsub) {
      await this.pubsub.unsubscribeFromReply(pending.gameId, commandId);
    }

    if (success) {
      pending.resolve(result);
    } else {
      pending.reject(new Error(error ?? "Command failed"));
    }
  }

  /** Handle incoming command from another instance */
  private async handleRemoteCommand(command: GameCommand): Promise<void> {
    const { commandId, gameId, type, userId, payload } = command;

    logger.debug({ gameId, commandId, type }, "Executing remote command");

    try {
      const gameService = getGameService();
      let result: unknown;

      switch (type) {
        case "move": {
          const { move, ply } = payload as { move: string; ply: number };
          result = await gameService.executeMove(gameId, userId, move, ply);
          break;
        }
        case "resign": {
          result = await gameService.executeResign(gameId, userId);
          break;
        }
        case "draw.offer": {
          result = await gameService.executeDrawOffer(gameId, userId);
          break;
        }
        case "draw.accept": {
          result = await gameService.executeDrawAccept(gameId, userId);
          break;
        }
        case "draw.decline": {
          result = await gameService.executeDrawDecline(gameId, userId);
          break;
        }
        case "join": {
          await gameService.executeJoin(gameId, userId);
          result = null;
          break;
        }
        default: {
          logger.warn({ gameId, commandId, type }, "Unknown command type");
          throw new Error(`Unknown command type: ${type}`);
        }
      }

      // Publish success reply
      if (this.pubsub) {
        await this.pubsub.publishReply(gameId, {
          commandId,
          success: true,
          result,
        });
      }

    } catch (error) {
      const err = error instanceof Error ? error : new Error(String(error));
      logger.error({ gameId, commandId, err }, "Remote command execution failed");

      // Publish error reply
      if (this.pubsub) {
        await this.pubsub.publishReply(gameId, {
          commandId,
          success: false,
          error: err.message,
        });
      }
    }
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