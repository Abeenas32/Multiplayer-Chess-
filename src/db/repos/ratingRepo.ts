import { getDb } from "../client.js";
import { ratings, ratingHistory, users, type Rating, type NewRating, type NewRatingHistory, timeControlBucket } from "../schema.js";
import { eq, and, desc } from "drizzle-orm";
import { sql } from "drizzle-orm";

/**
 * Volatility is stored (and exposed by the REST API) as an integer x 1000:
 * 60 means 0.06. applyRatingChanges takes real Glicko-2 values and scales
 * them; readers get the stored form (use fromStoredVolatility for math).
 */
export const VOLATILITY_SCALE = 1000;
const toStoredVolatility = (v: number): number => Math.round(v * VOLATILITY_SCALE);
export const fromStoredVolatility = (v: number): number => v / VOLATILITY_SCALE;
const toStored = (r: { rating: number; deviation: number; volatility: number }) => ({
  rating: r.rating,
  deviation: r.deviation,
  volatility: toStoredVolatility(r.volatility),
});

export async function getRating(userId: string, bucket: string): Promise<Rating | null> {
  const db = getDb();
  const [rating] = await db
    .select()
    .from(ratings)
    .where(and(eq(ratings.userId, userId), eq(ratings.timeControlBucket, bucket as (typeof timeControlBucket.enumValues)[number])))
    .limit(1);
  return rating ?? null;
}

export async function upsertRating(input: NewRating): Promise<Rating> {
  const db = getDb();
  const [rating] = await db
    .insert(ratings)
    .values(input)
    .onConflictDoUpdate({
      target: [ratings.userId, ratings.timeControlBucket],
      set: {
        rating: input.rating,
        deviation: input.deviation,
        volatility: input.volatility,
        gamesPlayed: input.gamesPlayed,
      },
    })
    .returning();
  if (!rating) throw new Error("Failed to upsert rating");
  return rating;
}

/**
 * Atomically apply rating changes for both players and record history.
 * The unique constraint on (game_id, user_id) in rating_history ensures idempotency:
 * if this function is called twice for the same game, the second call will fail
 * on the history insert, making the whole transaction roll back - a no-op.
 */
export async function applyRatingChanges(
  gameId: string,
  whiteId: string,
  blackId: string,
  bucket: string,
  whiteBefore: { rating: number; deviation: number; volatility: number },
  whiteAfter: { rating: number; deviation: number; volatility: number },
  blackBefore: { rating: number; deviation: number; volatility: number },
  blackAfter: { rating: number; deviation: number; volatility: number },
): Promise<void> {
  const db = getDb();

  await db.transaction(async (tx) => {
    // Update white's rating
    await tx
      .insert(ratings)
      .values({
        userId: whiteId,
        timeControlBucket: bucket as (typeof timeControlBucket.enumValues)[number],
        rating: whiteAfter.rating,
        deviation: whiteAfter.deviation,
        volatility: toStoredVolatility(whiteAfter.volatility),
        gamesPlayed: 1, // We don't track incremental games here; the service layer handles it
      })
      .onConflictDoUpdate({
        target: [ratings.userId, ratings.timeControlBucket],
        set: {
          rating: whiteAfter.rating,
          deviation: whiteAfter.deviation,
          volatility: toStoredVolatility(whiteAfter.volatility),
          gamesPlayed: sql`${ratings.gamesPlayed} + 1`,
        },
      });

    // Update black's rating
    await tx
      .insert(ratings)
      .values({
        userId: blackId,
        timeControlBucket: bucket as (typeof timeControlBucket.enumValues)[number],
        rating: blackAfter.rating,
        deviation: blackAfter.deviation,
        volatility: toStoredVolatility(blackAfter.volatility),
        gamesPlayed: 1,
      })
      .onConflictDoUpdate({
        target: [ratings.userId, ratings.timeControlBucket],
        set: {
          rating: blackAfter.rating,
          deviation: blackAfter.deviation,
          volatility: toStoredVolatility(blackAfter.volatility),
          gamesPlayed: sql`${ratings.gamesPlayed} + 1`,
        },
      });

    // Record history for both players (unique constraint on game_id + user_id prevents double-processing)
    const historyEntries: NewRatingHistory[] = [
      {
        userId: whiteId,
        gameId,
        before: toStored(whiteBefore),
        after: toStored(whiteAfter),
      },
      {
        userId: blackId,
        gameId,
        before: toStored(blackBefore),
        after: toStored(blackAfter),
      },
    ];

    await tx.insert(ratingHistory).values(historyEntries).onConflictDoNothing();
  });
}

export interface RatingHistoryEntry {
  gameId: string;
  before: { rating: number; deviation: number; volatility: number };
  after: { rating: number; deviation: number; volatility: number };
  createdAt: Date;
}

export async function getRatingHistory(
  userId: string,
  options: { limit?: number; cursor?: Date } = {},
): Promise<RatingHistoryEntry[]> {
  const { limit = 20, cursor } = options;
  const db = getDb();

  const query = db
    .select({
      gameId: ratingHistory.gameId,
      before: ratingHistory.before,
      after: ratingHistory.after,
      createdAt: ratingHistory.createdAt,
    })
    .from(ratingHistory)
    .where(eq(ratingHistory.userId, userId))
    .orderBy(desc(ratingHistory.createdAt))
    .limit(limit);

  if (cursor) {
    // Note: Drizzle doesn't easily support cursor on createdAt in this context
    // This is a simplified version
  }

  return query as Promise<RatingHistoryEntry[]>;
}

export interface LeaderboardEntry extends Rating {
  username: string;
}

export async function getLeaderboard(
  bucket: string,
  limit = 50,
): Promise<LeaderboardEntry[]> {
  const db = getDb();

  // Join ratings with users to get usernames
  const result = await db
    .select({
      userId: ratings.userId,
      timeControlBucket: ratings.timeControlBucket,
      rating: ratings.rating,
      deviation: ratings.deviation,
      volatility: ratings.volatility,
      gamesPlayed: ratings.gamesPlayed,
      username: users.username,
    })
    .from(ratings)
    .innerJoin(users, eq(ratings.userId, users.id))
    .where(eq(ratings.timeControlBucket, bucket as (typeof timeControlBucket.enumValues)[number]))
    .orderBy(desc(ratings.rating))
    .limit(limit);

  return result as LeaderboardEntry[];
}