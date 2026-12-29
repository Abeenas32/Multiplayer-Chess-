import { v4 as uuidv4 } from "uuid";
import { beforeEach, describe, expect, it } from "vitest";
import { games, moves, ratingHistory, ratings, users } from "../../src/db/schema.js";
import { insertFinishedGame } from "../../src/db/repos/gameRepo.js";
import { Game } from "../../src/domain/game.js";
import { createRatingService } from "../../src/services/ratingService.js";
import { getTestDb } from "./setup.js";

const timeControl = { initialMs: 180_000, incrementMs: 2_000 };
let white: { id: string; username: string };
let black: { id: string; username: string };

/** White wins by resignation after one move. */
function finished(first = white, second = black) {
  const game = Game.create({ id: uuidv4(), white: first, black: second, timeControl });
  game.applyMove({ userId: first.id, move: "e2e4", ply: 0 });
  game.resign(second.id);
  const snapshot = game.toSnapshot();
  const save = () =>
    insertFinishedGame(snapshot, game.toPgn(), (tx) =>
      createRatingService().applyGameResult(tx, snapshot.id, first.id, second.id, timeControl, snapshot.result!),
    );
  return { snapshot, pgn: game.toPgn(), save };
}
const ratingOf = async (id: string) => (await getTestDb().select().from(ratings)).find((row) => row.userId === id);

beforeEach(async () => {
  white = { id: uuidv4(), username: "white" };
  black = { id: uuidv4(), username: "black" };
  await getTestDb().insert(users).values([white, black]);
});

describe("saving a finished game", () => {
  it("saves the game, its moves and both ratings", async () => {
    await finished().save();
    expect(await getTestDb().select().from(games)).toHaveLength(1);
    expect(await getTestDb().select().from(moves)).toHaveLength(1);
    expect(await getTestDb().select().from(ratingHistory)).toHaveLength(2);
    expect((await ratingOf(white.id))!.rating).toBeGreaterThan(1500);
    expect((await ratingOf(black.id))!.rating).toBeLessThan(1500);
  });

  it("saves nothing if the rating fails", async () => {
    const { snapshot, pgn } = finished();
    const crash = insertFinishedGame(snapshot, pgn, () => Promise.reject(new Error("crash")));
    await expect(crash).rejects.toThrow("crash");
    expect(await getTestDb().select().from(games)).toHaveLength(0);
    expect(await getTestDb().select().from(moves)).toHaveLength(0);
  });

  it("rates a game once, however often it is saved", async () => {
    const { save } = finished();
    await save();
    const once = await ratingOf(white.id);
    await save();
    await Promise.all([save(), save()]);
    expect(await ratingOf(white.id)).toEqual(once);
    expect(once!.gamesPlayed).toBe(1);
  });

  it("counts every game when several finish together", async () => {
    // Colours swapped, which would deadlock if players were locked in game order
    await Promise.all([0, 1, 2, 3, 4, 5].map((i) => (i % 2 ? finished(black, white) : finished()).save()));
    expect((await ratingOf(white.id))!.gamesPlayed).toBe(6);
    const history = (await getTestDb().select().from(ratingHistory)).filter((row) => row.userId === white.id);
    const starts = history.map((row) => (row.before as { rating: number; deviation: number }).deviation);
    expect(new Set(starts).size).toBe(6); // each one built on the one before
  });
});
