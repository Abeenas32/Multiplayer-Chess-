/**
 * Rating Service - Phase 10
 * Orchestrates Glicko-2 rating updates at game end.
 */
import { getBucket, glicko2Update, type GlickoRating } from "../domain/rating.js";
import { getRating, applyRatingChanges, fromStoredVolatility } from "../db/repos/ratingRepo.js";
import type { TimeControl } from "../domain/types.js";
import { createLogger } from "../lib/logger.js";
import type { GameResultCode, GameEndReason } from "../domain/result.js";

const logger = createLogger();

type GameResult = {
  result: GameResultCode;
  reason: GameEndReason;
  winner: "w" | "b" | null;
};

export class RatingService {
  /** Apply rating changes for a finished game */
  async applyGameResult(
    gameId: string,
    whiteId: string,
    blackId: string,
    timeControl: TimeControl,
    result: GameResult,
  ): Promise<void> {
    const bucket = getBucket(timeControl);

    // Load current ratings
    const whiteRatingData = await getRating(whiteId, bucket);
    const blackRatingData = await getRating(blackId, bucket);

    const whiteRating: GlickoRating = whiteRatingData
      ? { rating: whiteRatingData.rating, deviation: whiteRatingData.deviation, volatility: fromStoredVolatility(whiteRatingData.volatility) }
      : { rating: 1500, deviation: 350, volatility: 0.06 };

    const blackRating: GlickoRating = blackRatingData
      ? { rating: blackRatingData.rating, deviation: blackRatingData.deviation, volatility: fromStoredVolatility(blackRatingData.volatility) }
      : { rating: 1500, deviation: 350, volatility: 0.06 };

    // Compute scores
    const whiteScore: 1 | 0.5 | 0 = result.result === "1-0" ? 1 : result.result === "0-1" ? 0 : 0.5;
    const blackScore: 1 | 0.5 | 0 = 1 - whiteScore as 1 | 0.5 | 0;

    // Store before states for history
    const whiteBefore = { rating: whiteRating.rating, deviation: whiteRating.deviation, volatility: whiteRating.volatility };
    const blackBefore = { rating: blackRating.rating, deviation: blackRating.deviation, volatility: blackRating.volatility };

    // Apply Glicko-2 update
    const updatedWhite = glicko2Update(whiteRating, [{ opponentRating: blackRating, score: whiteScore }]);
    const updatedBlack = glicko2Update(blackRating, [{ opponentRating: whiteRating, score: blackScore }]);

    // Atomic DB update with idempotency (unique constraint on rating_history)
    await applyRatingChanges(
      gameId,
      whiteId,
      blackId,
      bucket,
      whiteBefore,
      { rating: updatedWhite.rating, deviation: updatedWhite.deviation, volatility: updatedWhite.volatility },
      blackBefore,
      { rating: updatedBlack.rating, deviation: updatedBlack.deviation, volatility: updatedBlack.volatility },
    );

    logger.info(
      {
        gameId,
        whiteId,
        blackId,
        bucket,
        whiteBefore,
        whiteAfter: updatedWhite,
        blackBefore,
        blackAfter: updatedBlack,
      },
      "Ratings updated",
    );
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

// Export for handlers
export const ratingService = {
  applyGameResult: (
    gameId: string,
    whiteId: string,
    blackId: string,
    timeControl: TimeControl,
    result: GameResult,
  ) => getRatingService().applyGameResult(gameId, whiteId, blackId, timeControl, result),
};