import { getDb, type Transaction } from "../client.js";
import { games, moves, type Game, type NewGame, type Move, type NewMove } from "../schema.js";
import { eq, desc, and, getTableColumns, lt, or, sql } from "drizzle-orm";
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
 * Persist a finished game and all its moves in one transaction. `rate` runs
 * inside it, so a crash can't leave a saved game without its rating changes.
 */
export async function insertFinishedGame(
  snapshot: GameSnapshot,
  pgn: string,
  rate?: (tx: Transaction) => Promise<void>,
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
        rated: snapshot.rated,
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

    await rate?.(tx);
  });
}

/**
 * Keyset pagination for user's finished games.
 * Returns games where ended_at < cursor (or all if cursor undefined), ordered by ended_at DESC.
 * Moves are only counted: a list doesn't show them, and there can be hundreds per game.
 */
export async function listGamesByUser(
  userId: string,
  options: { limit?: number; cursor?: Date } = {},
): Promise<(Game & { moveCount: number })[]> {
  const { limit = 20, cursor } = options;
  const db = getDb();

  // Filter by player in SQL; served by (white_id, ended_at) / (black_id, ended_at)
  return db
    .select({
      ...getTableColumns(games),
      moveCount: sql<number>`(SELECT count(*)::int FROM moves WHERE moves.game_id = games.id)`,
    })
    .from(games)
    .where(
      and(
        eq(games.status, "finished"),
        or(eq(games.whiteId, userId), eq(games.blackId, userId)),
        cursor ? lt(games.endedAt, cursor) : undefined,
      ),
    )
    .orderBy(desc(games.endedAt))
    .limit(limit);
}

export async function getGameMoves(gameId: string): Promise<Move[]> {
  const db = getDb();
  return db.select().from(moves).where(eq(moves.gameId, gameId)).orderBy(moves.ply);
}