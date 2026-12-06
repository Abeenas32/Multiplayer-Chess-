/**
 * Matchmaker Worker - Background worker that ticks every 500ms to find matches.
 */
import { createLogger } from "../lib/logger.js";
import { getMatchmakingService } from "../services/matchmakingService.js";

const logger = createLogger({ level: "info" });

const TICK_INTERVAL_MS = 500;

export class MatchmakerWorker {
  private intervalId: NodeJS.Timeout | null = null;
  private running = false;

  start(): void {
    if (this.running) return;
    this.running = true;

    this.intervalId = setInterval(() => void this.tick(), TICK_INTERVAL_MS);
    this.intervalId.unref(); // Don't prevent process exit

    logger.info({ intervalMs: TICK_INTERVAL_MS }, "Matchmaker worker started");
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;

    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }

    logger.info("Matchmaker worker stopped");
  }

  private async tick(): Promise<void> {
    if (!this.running) return;

    try {
      const matchmakingService = getMatchmakingService();
      await matchmakingService.tick();
    } catch (error) {
      logger.error({ err: error }, "Matchmaker worker tick error");
    }
  }
}

// Singleton instance
let matchmakerWorkerInstance: MatchmakerWorker | null = null;

export function createMatchmakerWorker(): MatchmakerWorker {
  if (!matchmakerWorkerInstance) {
    matchmakerWorkerInstance = new MatchmakerWorker();
  }
  return matchmakerWorkerInstance;
}

export function getMatchmakerWorker(): MatchmakerWorker {
  if (!matchmakerWorkerInstance) {
    throw new Error("MatchmakerWorker not initialized");
  }
  return matchmakerWorkerInstance;
}