import { describe, expect, it } from "vitest";
import { Game, INITIAL_FEN } from "../../src/domain/game.js";
import { GameEndReason, GameResultCode } from "../../src/domain/result.js";
import type { AppliedMove, GameSnapshot, PublicGameView } from "../../src/domain/types.js";

const white = { id: "white-id", username: "alice" };
const black = { id: "black-id", username: "bob" };
const startedAt = "2026-01-01T00:00:00.000Z";
const timeControl = { initialMs: 180_000, incrementMs: 0 };

function newGame(fen?: string): Game {
  return Game.create({
    id: "game-1",
    white,
    black,
    timeControl,
    startedAt,
    ...(fen === undefined ? {} : { fen }),
  });
}

function expectApplied(result: AppliedMove | { ok: false }): AppliedMove {
  expect(result.ok).toBe(true);
  if (!result.ok) {
    throw new Error("expected move to apply");
  }
  return result;
}

function play(game: Game, uci: string): AppliedMove {
  const view = game.toPublicView();
  const userId = view.turn === "w" ? white.id : black.id;
  return expectApplied(game.applyMove({ userId, move: uci, ply: view.ply }));
}

describe("Game.create", () => {
  it("starts from the standard position with white to move", () => {
    const view = newGame().toPublicView();
    expect(view.fen).toBe(INITIAL_FEN);
    expect(view.ply).toBe(0);
    expect(view.turn).toBe("w");
    expect(view.status).toBe("active");
    expect(view.result).toBeNull();
    expect(view.drawOffer).toBeNull();
    expect(view.moves).toEqual([]);
    expect(view.startedAt).toBe(startedAt);
  });

  it("rejects the same player on both sides", () => {
    expect(() =>
      Game.create({
        id: "game-1",
        white,
        black: white,
        timeControl,
        startedAt,
      }),
    ).toThrow(/different players/);
  });

  it("rejects a non-positive clock", () => {
    expect(() =>
      Game.create({
        id: "game-1",
        white,
        black,
        timeControl: { initialMs: 0, incrementMs: 0 },
        startedAt,
      }),
    ).toThrow(/initialMs/);
  });

  it("rejects an invalid fen", () => {
    expect(() => newGame("not-a-fen")).toThrow(/Invalid FEN/);
  });

  it("rejects an invalid startedAt", () => {
    expect(() =>
      Game.create({
        id: "game-1",
        white,
        black,
        timeControl,
        startedAt: "tomorrow",
      }),
    ).toThrow(/startedAt/);
  });
});

describe("Game.applyMove", () => {
  it("plays a legal opening move and records san plus uci", () => {
    const game = newGame();
    const applied = play(game, "e2e4");
    expect(applied).toMatchObject({
      duplicate: false,
      ply: 0,
      san: "e4",
      uci: "e2e4",
      result: null,
    });
    const view = game.toPublicView();
    expect(view.ply).toBe(1);
    expect(view.turn).toBe("b");
    expect(view.moves).toEqual([{ ply: 0, san: "e4", uci: "e2e4" }]);
  });

  it("accepts SAN as well as UCI", () => {
    const game = newGame();
    const applied = expectApplied(game.applyMove({ userId: white.id, move: "e4", ply: 0 }));
    expect(applied.uci).toBe("e2e4");
    expect(applied.san).toBe("e4");
  });

  it("lets black reply", () => {
    const game = newGame();
    play(game, "e2e4");
    const applied = play(game, "e7e5");
    expect(applied).toMatchObject({ ply: 1, san: "e5", uci: "e7e5" });
    expect(game.toPublicView().turn).toBe("w");
  });

  it("rejects an illegal move", () => {
    const game = newGame();
    const result = game.applyMove({ userId: white.id, move: "e2e5", ply: 0 });
    expect(result).toMatchObject({ ok: false, code: "illegal_move" });
  });

  it("does not mutate state when the move is illegal", () => {
    const game = newGame();
    const before = game.toSnapshot();
    game.applyMove({ userId: white.id, move: "e2e5", ply: 0 });
    expect(game.toSnapshot()).toEqual(before);
  });

  it("rejects an empty move", () => {
    const result = newGame().applyMove({ userId: white.id, move: "   ", ply: 0 });
    expect(result).toMatchObject({ ok: false, code: "illegal_move" });
  });

  it("rejects a move by the opponent on white's turn", () => {
    const result = newGame().applyMove({ userId: black.id, move: "e7e5", ply: 0 });
    expect(result).toMatchObject({ ok: false, code: "wrong_turn" });
  });

  it("rejects a second white move before black replies", () => {
    const game = newGame();
    play(game, "e2e4");
    const result = game.applyMove({ userId: white.id, move: "g1f3", ply: 1 });
    expect(result).toMatchObject({ ok: false, code: "wrong_turn" });
    expect(game.toPublicView().ply).toBe(1);
  });

  it("rejects a player who is not in the game", () => {
    const result = newGame().applyMove({ userId: "stranger", move: "e2e4", ply: 0 });
    expect(result).toMatchObject({ ok: false, code: "not_participant" });
  });

  it("treats a duplicate ply as an idempotent success", () => {
    const game = newGame();
    play(game, "e2e4");
    const before = game.toSnapshot();
    const again = game.applyMove({ userId: white.id, move: "e2e4", ply: 0 });
    expect(again).toMatchObject({ ok: true, duplicate: true, ply: 0, uci: "e2e4", san: "e4" });
    expect(game.toSnapshot()).toEqual(before);
  });

  it("treats the SAN form of an already played ply as a duplicate", () => {
    const game = newGame();
    play(game, "e2e4");
    const again = game.applyMove({ userId: white.id, move: "e4", ply: 0 });
    expect(again).toMatchObject({ ok: true, duplicate: true, uci: "e2e4" });
    expect(game.toPublicView().ply).toBe(1);
  });

  it("rejects a different move for a ply that was already played", () => {
    const game = newGame();
    play(game, "e2e4");
    const result = game.applyMove({ userId: white.id, move: "a2a3", ply: 0 });
    expect(result).toMatchObject({ ok: false, code: "stale_ply" });
    expect(game.toPublicView().moves).toHaveLength(1);
  });

  it("keeps later plies intact when an earlier ply is retried", () => {
    const game = newGame();
    play(game, "e2e4");
    play(game, "e7e5");
    const before = game.toSnapshot();
    const again = game.applyMove({ userId: white.id, move: "e2e4", ply: 0 });
    expect(again).toMatchObject({ ok: true, duplicate: true });
    expect(game.toSnapshot()).toEqual(before);
  });

  it("rejects a ply from the future", () => {
    const result = newGame().applyMove({ userId: white.id, move: "e2e4", ply: 2 });
    expect(result).toMatchObject({ ok: false, code: "ply_mismatch" });
  });

  it("rejects a negative ply", () => {
    const result = newGame().applyMove({ userId: white.id, move: "e2e4", ply: -1 });
    expect(result).toMatchObject({ ok: false, code: "ply_mismatch" });
  });

  it("requires a promotion piece when a pawn reaches the last rank", () => {
    const game = newGame("8/4P3/8/8/k7/8/8/4K3 w - - 0 1");
    const result = game.applyMove({ userId: white.id, move: "e7e8", ply: 0 });
    expect(result).toMatchObject({ ok: false, code: "promotion_required" });
    expect(game.toPublicView().ply).toBe(0);
  });

  it("requires a promotion piece for SAN without a piece", () => {
    const game = newGame("8/4P3/8/8/k7/8/8/4K3 w - - 0 1");
    const result = game.applyMove({ userId: white.id, move: "e8", ply: 0 });
    expect(result).toMatchObject({ ok: false, code: "promotion_required" });
  });

  it("promotes to a queen", () => {
    const game = newGame("8/4P3/8/8/k7/8/8/4K3 w - - 0 1");
    const applied = play(game, "e7e8q");
    expect(applied).toMatchObject({ san: "e8=Q", uci: "e7e8q", result: null });
    expect(game.toPublicView().fen.startsWith("4Q3/")).toBe(true);
  });

  it("promotes to a knight", () => {
    const game = newGame("8/4P3/8/8/k7/8/8/4K3 w - - 0 1");
    const applied = play(game, "e7e8n");
    expect(applied.uci).toBe("e7e8n");
    expect(applied.san).toBe("e8=N");
  });

  it("rejects a promotion piece that is not a piece", () => {
    const game = newGame("8/4P3/8/8/k7/8/8/4K3 w - - 0 1");
    const result = game.applyMove({ userId: white.id, move: "e7e8x", ply: 0 });
    // Invalid promotion piece (x) is detected as missing promotion before move validation
    expect(result).toMatchObject({ ok: false, code: "promotion_required" });
  });

  it.each(["e1d1", "Kd1", "a2a4", "a4", "h1h8", "Rh8"])("lets you play %s instead of promoting", (move) => {
    const game = newGame("8/4P3/8/8/3k4/8/P7/4K2R w - - 0 1");
    expect(game.applyMove({ userId: white.id, move, ply: 0 })).toMatchObject({ ok: true });
  });

  it.each(["e7d8", "exd8", "e7d8x"])("requires a promotion piece for the capture %s", (move) => {
    const game = newGame("3r4/4P3/8/8/k7/8/8/4K3 w - - 0 1");
    expect(game.applyMove({ userId: white.id, move, ply: 0 })).toMatchObject({ code: "promotion_required" });
  });

  it("refuses a promotion piece on a move that doesn't promote", () => {
    expect(newGame().applyMove({ userId: white.id, move: "e2e4q", ply: 0 })).toMatchObject({ code: "illegal_move" });
  });

  it("reads Bxc8 as the bishop, not the b-pawn", () => {
    const game = newGame("2r5/1P6/8/5B2/1k6/8/8/4K3 w - - 0 1");
    expect(game.applyMove({ userId: white.id, move: "Bxc8", ply: 0 })).toMatchObject({ ok: true });
  });

  it("plays kingside castling", () => {
    const game = newGame("r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1");
    const applied = play(game, "e1g1");
    expect(applied).toMatchObject({ san: "O-O", uci: "e1g1" });
    expect(game.toPublicView().fen).toBe("r3k2r/8/8/8/8/8/8/R4RK1 b kq - 1 1");
  });

  it("plays en passant", () => {
    const game = newGame("rnbqkbnr/ppp1p1pp/8/3pPp2/8/8/PPPP1PPP/RNBQKBNR w KQkq f6 0 3");
    const applied = play(game, "e5f6");
    expect(applied).toMatchObject({ san: "exf6", uci: "e5f6" });
    expect(game.toPublicView().fen).toBe(
      "rnbqkbnr/ppp1p1pp/5P2/3p4/8/8/PPPP1PPP/RNBQKBNR b KQkq - 0 3",
    );
  });
});

describe("terminal states", () => {
  it("ends on fool's mate", () => {
    const game = newGame();
    play(game, "f2f3");
    play(game, "e7e5");
    play(game, "g2g4");
    const applied = play(game, "d8h4");
    expect(applied.result).toEqual({
      result: GameResultCode.blackWin,
      reason: GameEndReason.checkmate,
      winner: "b",
    });
    const view = game.toPublicView();
    expect(view.status).toBe("finished");
    expect(view.ply).toBe(4);
    expect(view.legalMoves).toEqual([]);
  });

  it("rejects a new move after checkmate", () => {
    const game = newGame();
    play(game, "f2f3");
    play(game, "e7e5");
    play(game, "g2g4");
    play(game, "d8h4");
    const result = game.applyMove({ userId: white.id, move: "g2g3", ply: 4 });
    expect(result).toMatchObject({ ok: false, code: "game_over" });
  });

  it("retries the mating move idempotently", () => {
    const game = newGame();
    play(game, "f2f3");
    play(game, "e7e5");
    play(game, "g2g4");
    play(game, "d8h4");
    const before = game.toSnapshot();
    const again = game.applyMove({ userId: black.id, move: "d8h4", ply: 3 });
    expect(again).toMatchObject({
      ok: true,
      duplicate: true,
      result: { reason: GameEndReason.checkmate, winner: "b" },
    });
    expect(game.toSnapshot()).toEqual(before);
  });

  it("ends on scholar's mate", () => {
    const game = newGame();
    for (const uci of ["e2e4", "e7e5", "f1c4", "b8c6", "d1h5", "g8f6", "h5f7"]) {
      play(game, uci);
    }
    expect(game.toPublicView().result).toEqual({
      result: GameResultCode.whiteWin,
      reason: GameEndReason.checkmate,
      winner: "w",
    });
  });

  it("recognizes stalemate from the loaded position", () => {
    const view = newGame("7k/5Q2/6K1/8/8/8/8/8 b - - 0 1").toPublicView();
    expect(view.status).toBe("finished");
    expect(view.result).toEqual({
      result: GameResultCode.draw,
      reason: GameEndReason.stalemate,
      winner: null,
    });
  });

  it("recognizes insufficient material", () => {
    const view = newGame("8/8/8/8/8/8/k7/7K w - - 0 1").toPublicView();
    expect(view.result).toEqual({
      result: GameResultCode.draw,
      reason: GameEndReason.insufficientMaterial,
      winner: null,
    });
  });

  it("recognizes the fifty-move rule", () => {
    const view = newGame("8/8/4k3/8/8/8/3Q4/4K3 b - - 100 80").toPublicView();
    expect(view.result).toEqual({
      result: GameResultCode.draw,
      reason: GameEndReason.fiftyMove,
      winner: null,
    });
  });

  it("recognizes threefold repetition", () => {
    const game = newGame();
    const sequence = ["g1f3", "g8f6", "f3g1", "f6g8", "g1f3", "g8f6", "f3g1", "f6g8"];
    for (const uci of sequence.slice(0, 7)) {
      play(game, uci);
    }
    expect(game.toPublicView().status).toBe("active");
    const last = play(game, "f6g8");
    expect(last.result).toEqual({
      result: GameResultCode.draw,
      reason: GameEndReason.threefoldRepetition,
      winner: null,
    });
  });

  it("returns null from checkTerminalState while the game is ongoing", () => {
    const game = newGame();
    expect(game.checkTerminalState()).toBeNull();
    play(game, "e2e4");
    expect(game.checkTerminalState()).toBeNull();
  });
});

describe("resignation and draws", () => {
  it("awards the win to black when white resigns", () => {
    const result = newGame().resign(white.id);
    expect(result).toEqual({
      ok: true,
      result: {
        result: GameResultCode.blackWin,
        reason: GameEndReason.resignation,
        winner: "b",
      },
    });
  });

  it("awards the win to white when black resigns", () => {
    const game = newGame();
    const result = game.resign(black.id);
    expect(result).toMatchObject({
      ok: true,
      result: { result: GameResultCode.whiteWin, winner: "w", reason: GameEndReason.resignation },
    });
    expect(game.toPublicView().status).toBe("finished");
  });

  it("rejects resignation from a spectator", () => {
    expect(newGame().resign("stranger")).toMatchObject({ ok: false, code: "not_participant" });
  });

  it("rejects a second resignation", () => {
    const game = newGame();
    game.resign(white.id);
    expect(game.resign(black.id)).toMatchObject({ ok: false, code: "game_over" });
  });

  it("rejects moves after resignation", () => {
    const game = newGame();
    game.resign(white.id);
    expect(game.applyMove({ userId: black.id, move: "e7e5", ply: 0 })).toMatchObject({
      ok: false,
      code: "game_over",
    });
  });

  it("accepts a draw offered by the opponent", () => {
    const game = newGame();
    expect(game.offerDraw(black.id)).toEqual({ ok: true, by: "b" });
    const accepted = game.acceptDraw(white.id);
    expect(accepted).toEqual({
      ok: true,
      result: {
        result: GameResultCode.draw,
        reason: GameEndReason.agreement,
        winner: null,
      },
    });
    expect(game.toPublicView().status).toBe("finished");
    expect(game.toPublicView().drawOffer).toBeNull();
  });

  it("lets the opponent decline a draw", () => {
    const game = newGame();
    game.offerDraw(white.id);
    expect(game.declineDraw(black.id)).toEqual({ ok: true });
    expect(game.toPublicView().drawOffer).toBeNull();
    expect(game.toPublicView().status).toBe("active");
  });

  it("lets the offerer withdraw the offer", () => {
    const game = newGame();
    game.offerDraw(white.id);
    expect(game.declineDraw(white.id)).toEqual({ ok: true });
    expect(game.offerDraw(black.id)).toEqual({ ok: true, by: "b" });
  });

  it("clears a pending draw offer when a move is played", () => {
    const game = newGame();
    game.offerDraw(black.id);
    play(game, "e2e4");
    expect(game.toPublicView().drawOffer).toBeNull();
    expect(game.toPublicView().ply).toBe(1);
  });

  it("rejects accepting a draw that was never offered", () => {
    expect(newGame().acceptDraw(white.id)).toMatchObject({ ok: false, code: "draw_not_offered" });
  });

  it("rejects declining a draw that was never offered", () => {
    expect(newGame().declineDraw(white.id)).toMatchObject({ ok: false, code: "draw_not_offered" });
  });

  it("rejects the offerer accepting their own draw", () => {
    const game = newGame();
    game.offerDraw(white.id);
    expect(game.acceptDraw(white.id)).toMatchObject({ ok: false, code: "draw_not_recipient" });
    expect(game.toPublicView().status).toBe("active");
  });

  it("rejects a second draw offer while one is pending", () => {
    const game = newGame();
    game.offerDraw(white.id);
    expect(game.offerDraw(black.id)).toMatchObject({ ok: false, code: "draw_already_pending" });
  });

  it("rejects draw actions from a spectator", () => {
    const game = newGame();
    expect(game.offerDraw("stranger")).toMatchObject({ ok: false, code: "not_participant" });
    game.offerDraw(white.id);
    expect(game.acceptDraw("stranger")).toMatchObject({ ok: false, code: "not_participant" });
    expect(game.declineDraw("stranger")).toMatchObject({ ok: false, code: "not_participant" });
  });

  it("rejects draw actions after the game is over", () => {
    const game = newGame();
    game.resign(white.id);
    expect(game.offerDraw(black.id)).toMatchObject({ ok: false, code: "game_over" });
    expect(game.acceptDraw(black.id)).toMatchObject({ ok: false, code: "game_over" });
    expect(game.declineDraw(black.id)).toMatchObject({ ok: false, code: "game_over" });
  });

  it("clears the draw offer when a player resigns", () => {
    const game = newGame();
    game.offerDraw(white.id);
    game.resign(black.id);
    expect(game.toPublicView().drawOffer).toBeNull();
    expect(game.toPublicView().result?.reason).toBe(GameEndReason.resignation);
  });
});

describe("snapshots and public view", () => {
  it("lists the side-to-move legal moves", () => {
    const view = newGame().toPublicView();
    expect(view.legalMoves).toContain("e2e4");
    expect(view.legalMoves).not.toContain("e7e5");
  });

  it("round-trips an in-progress game and can continue", () => {
    const game = newGame();
    play(game, "e2e4");
    play(game, "e7e5");
    game.offerDraw(white.id);
    const restored = Game.fromSnapshot(game.toSnapshot());
    expect(restored.toSnapshot()).toEqual(game.toSnapshot());
    play(restored, "g1f3");
    expect(restored.toPublicView().ply).toBe(3);
    expect(restored.toPublicView().drawOffer).toBeNull();
  });

  it("round-trips a resigned game", () => {
    const game = newGame();
    play(game, "e2e4");
    game.resign(white.id);
    const restored = Game.fromSnapshot(game.toSnapshot());
    expect(restored.toPublicView().result).toEqual(game.toPublicView().result);
    expect(restored.applyMove({ userId: black.id, move: "e7e5", ply: 1 })).toMatchObject({
      ok: false,
      code: "game_over",
    });
  });

  it("round-trips a checkmate", () => {
    const game = newGame();
    play(game, "f2f3");
    play(game, "e7e5");
    play(game, "g2g4");
    play(game, "d8h4");
    const restored = Game.fromSnapshot(game.toSnapshot());
    expect(restored.toSnapshot()).toEqual(game.toSnapshot());
  });

  it("rejects a snapshot whose ply does not match history", () => {
    const snapshot: GameSnapshot = newGame().toSnapshot();
    expect(() => Game.fromSnapshot({ ...snapshot, ply: 2 })).toThrow(/ply does not match/);
  });

  it("rejects a snapshot that fails to replay", () => {
    const game = newGame();
    play(game, "e2e4");
    const snapshot = game.toSnapshot();
    const move = snapshot.moves[0];
    if (!move) throw new Error("missing move");
    snapshot.moves[0] = { ...move, uci: "e2e5" };
    expect(() => Game.fromSnapshot(snapshot)).toThrow(/illegal/);
  });

  it("does not expose internal move arrays through the public view", () => {
    const game = newGame();
    play(game, "e2e4");
    const view: PublicGameView = game.toPublicView();
    view.moves.push({ ply: 9, san: "Qh5", uci: "d1h5" });
    expect(game.toPublicView().moves).toHaveLength(1);
  });
});

describe("Game.flag / abandon / toPgn", () => {
  it("records a timeout loss for the flagged side", () => {
    const game = newGame();
    play(game, "e2e4");
    const result = game.flag(game.turn());
    expect(result).toMatchObject({ result: GameResultCode.whiteWin, reason: GameEndReason.timeout, winner: "w" });
    expect(game.toSnapshot().status).toBe("finished");
  });

  it("does nothing once the game is over", () => {
    const game = newGame();
    game.resign(white.id);
    expect(game.flag("b")).toBeNull();
    expect(game.abandon(black.id)).toBeNull();
    expect(game.toSnapshot().result?.reason).toBe(GameEndReason.resignation);
  });

  it("records an abandonment loss and ignores non-participants", () => {
    const game = newGame();
    expect(game.abandon("stranger")).toBeNull();
    expect(game.abandon(white.id)).toMatchObject({ reason: GameEndReason.abandonment, winner: "b" });
  });

  it("survives a snapshot round trip after a timeout", () => {
    const game = newGame();
    game.flag("w");
    const restored = Game.fromSnapshot(game.toSnapshot());
    expect(restored.toSnapshot().result?.reason).toBe(GameEndReason.timeout);
  });

  it("exports PGN with headers, move numbers, checks and result", () => {
    const game = newGame();
    for (const uci of ["e2e4", "e7e5", "d1h5", "b8c6", "f1c4", "g8f6", "h5f7"]) play(game, uci);
    const pgn = game.toPgn();
    expect(pgn).toContain('[White "alice"]');
    expect(pgn).toContain('[Result "1-0"]');
    expect(pgn).toContain("1. e4 e5 2. Qh5 Nc6 3. Bc4 Nf6 4. Qxf7# 1-0");
  });
});
