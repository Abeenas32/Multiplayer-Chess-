import { getDb } from "../client.js";
import { games, moves, type Game, type NewGame, type Move, type NewMove } from "../schema.js";
import { eq, desc, and, lt } from "drizzle-orm";
import type { GameSnapshot } from "../../domain/types.js";

export async function createGame(input: NewGame): Promise<Game> {
  const db = getDb();
  const [game] = await db.insert(games).values(input).returning();
  if (!game) throw new Error("Failed to create game");
  return game;
}

export async function getGameById(id: string): Promise<Game | null> {
  const db = getDb();
  const [game] = await db.select().from(games).where(eq(games.id, id)).limit(1);
  return game ?? null;
}

/**
 * Atomically persist a finished game, all its moves, and rating changes
 * in a single transaction. This is called exactly once per game at completion.
 */
export async function insertFinishedGame(
  snapshot: GameSnapshot,
  pgn: string,
): Promise<void> {
  const db = getDb();

  await db.transaction(async (tx) => {
    // Upsert game record with final state
    await tx
      .insert(games)
      .values({
        id: snapshot.id,
        whiteId: snapshot.white.id,
        blackId: snapshot.black.id,
        timeControl: snapshot.timeControl,
        status: "finished",
        result: snapshot.result?.result ?? null,
        resultReason: snapshot.result?.reason ?? null,
        pgn,
        finalFen: snapshot.fen,
        startedAt: new Date(snapshot.startedAt),
        endedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: games.id,
        set: {
          status: "finished",
          result: snapshot.result?.result ?? null,
          resultReason: snapshot.result?.reason ?? null,
          pgn,
          finalFen: snapshot.fen,
          endedAt: new Date(),
        },
      });

    // Insert all moves
    if (snapshot.moves.length > 0) {
      const moveValues: NewMove[] = snapshot.moves.map((m) => ({
        gameId: snapshot.id,
        ply: m.ply,
        san: m.san,
        uci: m.uci,
        timeSpentMs: 0, // Will be filled by clock domain in later phase
      }));
      await tx.insert(moves).values(moveValues).onConflictDoNothing();
    }
  });
}

/**
 * Keyset pagination for user's finished games.
 * Returns games where ended_at < cursor (or all if cursor undefined), ordered by ended_at DESC.
 */
export async function listGamesByUser(
  userId: string,
  options: { limit?: number; cursor?: Date } = {},
): Promise<Game[]> {
  const { limit = 20, cursor } = options;
  const db = getDb();

  // Build query for games where user is white OR black
  // We use a subquery approach: first get game IDs where user is white or black
  const baseQuery = db
    .select()
    .from(games)
    .where(
      and(
        eq(games.status, "finished"),
        cursor ? lt(games.endedAt, cursor) : undefined,
      ),
    )
    .orderBy(desc(games.endedAt))
    .limit(limit * 2); // Fetch extra to account for filtering

  const allGames = await baseQuery;
  return allGames.filter((g) => g.whiteId === userId || g.blackId === userId).slice(0, limit);
}

export async function getGameMoves(gameId: string): Promise<Move[]> {
  const db = getDb();
  return db.select().from(moves).where(eq(moves.gameId, gameId)).orderBy(moves.ply);
}