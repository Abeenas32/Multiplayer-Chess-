import { getDb, type Transaction } from "../client.js";
import { ratings, ratingHistory, users, type Rating, type NewRating, type NewRatingHistory, timeControlBucket } from "../schema.js";
import { eq, and, desc, inArray, sql } from "drizzle-orm";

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

export async function getRating(
  userId: string,
  bucket: string,
  db: Transaction | ReturnType<typeof getDb> = getDb(),
): Promise<Rating | null> {
  const [rating] = await db
    .select()
    .from(ratings)
    .where(and(eq(ratings.userId, userId), eq(ratings.timeControlBucket, bucket as (typeof timeControlBucket.enumValues)[number])))
    .limit(1);
  return rating ?? null;
}

/** The ratings a player has, one per bucket they have played. */
export async function getRatings(userId: string): Promise<Rating[]> {
  return getDb().select().from(ratings).where(eq(ratings.userId, userId));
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

type Bucket = (typeof timeControlBucket.enumValues)[number];
type RatingValues = Parameters<typeof toStored>[0];

export interface RatingChange {
  userId: string;
  before: RatingValues;
  after: RatingValues;
}

/**
 * Hold both players until the transaction ends, so another game can't read a
 * rating we are about to change. Always in id order, so two can't deadlock.
 */
export async function lockPlayers(tx: Transaction, userIds: string[]): Promise<void> {
  await tx
    .select({ id: users.id })
    .from(users)
    .where(inArray(users.id, userIds))
    .orderBy(users.id)
    .for("no key update");
}

/**
 * Record the changes and apply them. The history rows go first: they are unique
 * per game and player, so if they already exist the game was rated before and
 * nothing changes. Returns false in that case.
 */
export async function applyRatingChanges(
  tx: Transaction,
  gameId: string,
  bucket: Bucket,
  changes: RatingChange[],
): Promise<boolean> {
  const history: NewRatingHistory[] = changes.map(({ userId, before, after }) => ({
    userId,
    gameId,
    before: toStored(before),
    after: toStored(after),
  }));
  const recorded = await tx
    .insert(ratingHistory)
    .values(history)
    .onConflictDoNothing()
    .returning({ userId: ratingHistory.userId });
  if (recorded.length === 0) return false;

  for (const { userId, after } of changes) {
    await tx
      .insert(ratings)
      .values({ userId, timeControlBucket: bucket, ...toStored(after), gamesPlayed: 1 })
      .onConflictDoUpdate({
        target: [ratings.userId, ratings.timeControlBucket],
        set: { ...toStored(after), gamesPlayed: sql`${ratings.gamesPlayed} + 1` },
      });
  }
  return true;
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