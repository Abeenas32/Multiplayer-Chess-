/**
 * Rating Service - Phase 10
 * Orchestrates Glicko-2 rating updates at game end.
 */
import { getBucket, glicko2Update, type GlickoRating } from "../domain/rating.js";
import {
  applyRatingChanges,
  fromStoredVolatility,
  getRating,
  lockPlayers,
  type RatingChange,
} from "../db/repos/ratingRepo.js";
import type { Transaction } from "../db/client.js";
import type { TimeControl } from "../domain/types.js";
import { createLogger } from "../lib/logger.js";
import type { GameResultCode, GameEndReason } from "../domain/result.js";

const logger = createLogger();

type GameResult = {
  result: GameResultCode;
  reason: GameEndReason;
  winner: "w" | "b" | null;
};

const NEW_PLAYER: GlickoRating = { rating: 1500, deviation: 350, volatility: 0.06 };

export class RatingService {
  /** Rate a finished game inside the transaction that saves it. Repeating it changes nothing. */
  async applyGameResult(
    tx: Transaction,
    gameId: string,
    whiteId: string,
    blackId: string,
    timeControl: TimeControl,
    result: GameResult,
  ): Promise<void> {
    const bucket = getBucket(timeControl);
    const current = async (userId: string): Promise<GlickoRating> => {
      const stored = await getRating(userId, bucket, tx);
      if (!stored) return NEW_PLAYER;
      const { rating, deviation, volatility } = stored;
      return { rating, deviation, volatility: fromStoredVolatility(volatility) };
    };

    await lockPlayers(tx, [whiteId, blackId]);
    const white = await current(whiteId);
    const black = await current(blackId);
    const score = result.winner === null ? 0.5 : result.winner === "w" ? 1 : 0;
    const changes: RatingChange[] = [
      {
        userId: whiteId,
        before: white,
        after: glicko2Update(white, [{ opponentRating: black, score }]),
      },
      {
        userId: blackId,
        before: black,
        after: glicko2Update(black, [{ opponentRating: white, score: (1 - score) as 0 | 0.5 | 1 }]),
      },
    ];

    const applied = await applyRatingChanges(tx, gameId, bucket, changes);
    logger.info({ gameId, bucket, changes }, applied ? "Ratings updated" : "Game was already rated");
  }
}

// Singleton instance
let ratingServiceInstance: RatingService | null = null;

export function createRatingService(): RatingService {
  if (!ratingServiceInstance) {
    ratingServiceInstance = new RatingService();
  }
  return ratingServiceInstance;
}

export function getRatingService(): RatingService {
  if (!ratingServiceInstance) {
    throw new Error("RatingService not initialized");
  }
  return ratingServiceInstance;
}
