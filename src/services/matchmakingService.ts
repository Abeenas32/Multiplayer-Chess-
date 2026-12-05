/**
 * Matchmaking Service - Phase 8 (stub for Phase 5/6)
 * Handles queue join/leave, match finding, and player pairing.
 */
import { createLogger } from "../lib/logger.js";
import type { Redis } from "ioredis";

const logger = createLogger({ level: "info" });

export interface MatchmakingServiceDeps {
  redis: Redis;
}

export class MatchmakingService {
  constructor(_deps: MatchmakingServiceDeps) {}

  async joinQueue(userId: string, _username: string, timeControl: string): Promise<void> {
    logger.info({ userId, timeControl }, "joinQueue called (stub)");
    // TODO: Phase 8 - implement actual matchmaking
    await Promise.resolve();
  }

  async leaveQueue(userId: string): Promise<void> {
    logger.info({ userId }, "leaveQueue called (stub)");
    // TODO: Phase 8 - implement actual matchmaking
    await Promise.resolve();
  }
}

// Singleton instance (will be initialized in main.ts)
let matchmakingServiceInstance: MatchmakingService | null = null;

export function createMatchmakingService(deps: MatchmakingServiceDeps): MatchmakingService {
  if (!matchmakingServiceInstance) {
    matchmakingServiceInstance = new MatchmakingService(deps);
  }
  return matchmakingServiceInstance;
}

export function getMatchmakingService(): MatchmakingService {
  if (!matchmakingServiceInstance) {
    throw new Error("MatchmakingService not initialized");
  }
  return matchmakingServiceInstance;
}

// Export for handlers
export const matchmakingService = {
  joinQueue: (userId: string, username: string, timeControl: string) =>
    getMatchmakingService().joinQueue(userId, username, timeControl),
  leaveQueue: (userId: string) => getMatchmakingService().leaveQueue(userId),
};