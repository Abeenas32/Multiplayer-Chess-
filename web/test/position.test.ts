import { describe, expect, it } from "vitest";
import { trackPieces } from "../src/components/chess/trackPieces";
import { OPERA_GAME } from "../src/game/operaGame";
import { capturedBy, materialBalance, play, replay, START_FEN } from "../src/game/position";
import { formatClock, outcomeFor } from "../src/lib/format";

describe("positions", () => {
  it("replays the Opera Game to mate", () => {
    expect(OPERA_GAME).toHaveLength(33);
    expect(OPERA_GAME.at(-1)?.san).toBe("Rd8#");
  });

  it("restores the check marks the server strips", () => {
    expect(replay(["e2e4", "f7f6", "d1h5"]).at(-1)?.san).toBe("Qh5+");
  });

  it("rejects illegal moves", () => expect(play(START_FEN, "e2e5")).toBeNull());

  it("counts captures and material", () => {
    const line = replay(["e2e4", "d7d5", "e4d5", "d8d5"]);
    expect(capturedBy(line, "w")).toEqual(["p"]);
    expect(capturedBy(line, "b")).toEqual(["p"]);
    expect(materialBalance(line[2]!.fen)).toBe(1);
  });
});

describe("piece tracking", () => {
  const idAt = (fen: string, pieces: ReturnType<typeof trackPieces>, square: string) =>
    trackPieces(pieces, fen).find(
      (piece) => "abcdefgh"[piece.file] === square[0] && 8 - piece.row === Number(square[1]),
    )?.id;

  it("keeps a piece's identity as it moves, captures and castles", () => {
    let pieces = trackPieces([], START_FEN);
    const pawn = idAt(START_FEN, pieces, "e2");
    const rook = idAt(START_FEN, pieces, "h1");
    const line = replay(["e2e4", "d7d5", "e4d5", "g8f6", "g1f3", "b8c6", "f1e2", "e7e6", "e1g1"]);
    for (const move of line) pieces = trackPieces(pieces, move.fen);
    const fen = line.at(-1)!.fen;
    expect(idAt(fen, pieces, "d5")).toBe(pawn);
    expect(idAt(fen, pieces, "f1")).toBe(rook);
    expect(new Set(pieces.map((piece) => piece.id)).size).toBe(pieces.length);
  });

  it("turns the promoting pawn into the new piece", () => {
    const before = "8/P6k/8/8/8/8/8/K7 w - - 0 1";
    const pieces = trackPieces([], before);
    expect(idAt("Q7/7k/8/8/8/8/8/K7 b - - 0 1", pieces, "a8")).toBe(idAt(before, pieces, "a7"));
  });
});

describe("formatting", () => {
  it.each([
    [180_000, "3:00"],
    [59_999, "0:59"],
    [19_950, "0:19.9"],
    [0, "0:00.0"],
    [-5, "0:00.0"],
  ])("shows %i ms as %s", (ms, text) => expect(formatClock(ms)).toBe(text));

  it("names the outcome from one side", () => {
    expect(outcomeFor("0-1", "b")).toBe("Won");
    expect(outcomeFor("0-1", "w")).toBe("Lost");
    expect(outcomeFor("1/2-1/2", "w")).toBe("Drew");
  });
});
