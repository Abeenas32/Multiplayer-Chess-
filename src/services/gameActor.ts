/**
 * Game Actor - Sequential per-game command queue.
 * Ensures single writer per game (architectural invariant).
 */

interface Command<T> {
  execute: () => Promise<T>;
  resolve: (value: T) => void;
  reject: (error: Error) => void;
}

type AnyCommand = Command<unknown>;

export class GameActor {
  private readonly queues = new Map<string, AnyCommand[]>();
  private readonly processing = new Set<string>();

  /** Enqueue a command for a game, returns promise that resolves with result */
  enqueue<T>(gameId: string, execute: () => Promise<T>): Promise<T> {
    return new Promise((resolve, reject) => {
      const queue = this.queues.get(gameId) ?? [];
      queue.push({ execute, resolve, reject } as AnyCommand);
      this.queues.set(gameId, queue);
      void this.processQueue(gameId);
    });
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
  getQueueLength(_gameId: string): number {
    return 0; // Not implemented for singleton pattern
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
  }
}

// Singleton instance
let gameActorInstance: GameActor | null = null;

export function createGameActor(): GameActor {
  if (!gameActorInstance) {
    gameActorInstance = new GameActor();
  }
  return gameActorInstance;
}

export function getGameActor(): GameActor {
  if (!gameActorInstance) {
    throw new Error("GameActor not initialized");
  }
  return gameActorInstance;
}