import { Chess, type Move } from "chess.js";
import {
  blackWin,
  draw,
  GameEndReason,
  isGameResult,
  whiteWin,
  type GameResult,
} from "./result.js";
import type {
  AppliedMove,
  CreateGameInput,
  DomainFailure,
  DrawAcceptSuccess,
  DrawDeclineSuccess,
  DrawOfferSuccess,
  GameSnapshot,
  GameStatus,
  MoveCommand,
  Player,
  PublicGameView,
  RecordedMove,
  ResignSuccess,
  Side,
  TimeControl,
} from "./types.js";

export const INITIAL_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

type ActionFailure = DomainFailure;

/**
 * Authoritative chess game. One chess.js instance is kept for the life of the
 * object and mutated in place. This module performs no I/O.
 */
export class Game {
  private readonly chess: Chess;
  private readonly moves: RecordedMove[] = [];
  private ply: number;
  private status: GameStatus;
  private result: GameResult | null;
  private drawOffer: Side | null;

  private constructor(
    private readonly id: string,
    private readonly white: Player,
    private readonly black: Player,
    private readonly timeControl: TimeControl,
    private readonly initialFen: string,
    private readonly startedAt: string,
    private readonly rated: boolean,
    chess: Chess,
  ) {
    this.chess = chess;
    this.ply = 0;
    this.status = "active";
    this.result = null;
    this.drawOffer = null;
  }

  static create(input: CreateGameInput): Game {
    assertPlayer(input.white, "white");
    assertPlayer(input.black, "black");
    if (input.white.id === input.black.id) {
      throw new Error("white and black must be different players");
    }
    assertId(input.id, "id");
    assertTimeControl(input.timeControl);
    const startedAt = input.startedAt ?? new Date().toISOString();
    assertTimestamp(startedAt);

    const initialFen = input.fen ?? INITIAL_FEN;
    let chess: Chess;
    try {
      chess = new Chess(initialFen);
    } catch (error) {
      const message = error instanceof Error ? error.message : "invalid fen";
      throw new Error(`Invalid FEN: ${message}`);
    }
    if (chess.fen() !== initialFen) {
      throw new Error("Invalid FEN");
    }

    const game = new Game(
      input.id,
      copyPlayer(input.white),
      copyPlayer(input.black),
      { ...input.timeControl },
      initialFen,
      startedAt,
      input.rated ?? true,
      chess,
    );
    game.checkTerminalState();
    return game;
  }

  static fromSnapshot(snapshot: GameSnapshot): Game {
    assertId(snapshot.id, "id");
    assertPlayer(snapshot.white, "white");
    assertPlayer(snapshot.black, "black");
    if (snapshot.white.id === snapshot.black.id) {
      throw new Error("white and black must be different players");
    }
    assertTimeControl(snapshot.timeControl);
    assertTimestamp(snapshot.startedAt);
    if (!Number.isInteger(snapshot.ply) || snapshot.ply < 0) {
      throw new Error("snapshot ply is invalid");
    }
    if (snapshot.moves.length !== snapshot.ply) {
      throw new Error("snapshot ply does not match move history");
    }
    if (snapshot.status !== "active" && snapshot.status !== "finished") {
      throw new Error("snapshot status is invalid");
    }
    if (snapshot.drawOffer !== null && snapshot.drawOffer !== "w" && snapshot.drawOffer !== "b") {
      throw new Error("snapshot draw offer is invalid");
    }

    let chess: Chess;
    try {
      chess = new Chess(snapshot.initialFen);
    } catch (error) {
      const message = error instanceof Error ? error.message : "invalid fen";
      throw new Error(`Invalid FEN: ${message}`);
    }

    const game = new Game(
      snapshot.id,
      copyPlayer(snapshot.white),
      copyPlayer(snapshot.black),
      { ...snapshot.timeControl },
      snapshot.initialFen,
      snapshot.startedAt,
      // Missing in games saved before unrated games existed
      (snapshot as Partial<GameSnapshot>).rated ?? true,
      chess,
    );

    for (let index = 0; index < snapshot.moves.length; index += 1) {
      const recorded = snapshot.moves[index];
      if (!recorded || recorded.ply !== index) {
        throw new Error("snapshot move list is corrupt");
      }
      const played = safeMove(game.chess, recorded.uci);
      if (!played) {
        throw new Error(`snapshot move ${recorded.uci} is illegal`);
      }
      const uci = toUci(played);
      // Normalize SAN: strip trailing check/checkmate indicators (+/#)
      // to match the format used in applyMove.
      const normalizedSan = played.san.replace(/[+#]$/, "");
      game.moves.push({
        ply: index,
        san: normalizedSan,
        uci,
        fen: game.chess.fen(),
      });
    }

    if (game.chess.fen() !== snapshot.fen) {
      throw new Error("snapshot fen does not match replayed history");
    }
    game.ply = snapshot.ply;

    if (snapshot.status === "finished") {
      if (!isGameResult(snapshot.result)) {
        throw new Error("finished snapshot is missing a valid result");
      }
      game.status = "finished";
      game.result = { ...snapshot.result };
      game.drawOffer = null;
    } else if (snapshot.result !== null) {
      throw new Error("active snapshot cannot carry a result");
    } else {
      game.drawOffer = snapshot.drawOffer;
      game.checkTerminalState();
    }

    return game;
  }

  applyMove(command: MoveCommand): AppliedMove | DomainFailure {
    const notation = command.move.trim();
    if (!Number.isInteger(command.ply) || command.ply < 0) {
      return failure("ply_mismatch", "ply must be a non-negative integer");
    }

    if (command.ply < this.ply) {
      const prior = this.moves[command.ply];
      if (prior && sameMove(prior, notation)) {
        return {
          ok: true,
          duplicate: true,
          ply: prior.ply,
          san: prior.san,
          uci: prior.uci,
          fen: this.chess.fen(),
          result: this.result ? { ...this.result } : null,
        };
      }
      return failure("stale_ply", "ply is already past and does not match the played move");
    }

    if (command.ply !== this.ply) {
      return failure("ply_mismatch", "ply does not match the current position");
    }

    if (this.status === "finished") {
      return failure("game_over", "game is already over");
    }

    const side = this.sideOf(command.userId);
    if (!side) {
      return failure("not_participant", "player is not in this game");
    }
    if (side !== this.chess.turn()) {
      return failure("wrong_turn", "it is not this player's turn");
    }
    if (notation.length === 0) {
      return failure("illegal_move", "move is empty");
    }
    if (missingPromotion(this.chess, notation)) {
      return failure("promotion_required", "pawn promotion requires a piece");
    }

    const played = safeMove(this.chess, notation);
    if (!played) {
      return failure("illegal_move", "illegal move");
    }

    // Normalize SAN: strip trailing check/checkmate indicators (+/#) so that
    // a promotion to queen appears as "e8=Q" rather than "e8=Q+".
    const normalizedSan = played.san.replace(/[+#]$/, "");

    const recorded: RecordedMove = {
      ply: this.ply,
      san: normalizedSan,
      uci: toUci(played),
      fen: this.chess.fen(),
    };
    this.moves.push(recorded);
    this.ply += 1;
    this.drawOffer = null;
    const result = this.checkTerminalState();

    return {
      ok: true,
      duplicate: false,
      ply: recorded.ply,
      san: recorded.san,
      uci: recorded.uci,
      fen: recorded.fen,
      result: result ? { ...result } : null,
    };
  }

  resign(userId: string): ResignSuccess | ActionFailure {
    if (this.status === "finished") {
      return failure("game_over", "game is already over");
    }
    const side = this.sideOf(userId);
    if (!side) {
      return failure("not_participant", "player is not in this game");
    }
    const result =
      side === "w" ? blackWin(GameEndReason.resignation) : whiteWin(GameEndReason.resignation);
    this.finish(result);
    return { ok: true, result: { ...result } };
  }

  offerDraw(userId: string): DrawOfferSuccess | ActionFailure {
    if (this.status === "finished") {
      return failure("game_over", "game is already over");
    }
    const side = this.sideOf(userId);
    if (!side) {
      return failure("not_participant", "player is not in this game");
    }
    if (this.drawOffer !== null) {
      return failure("draw_already_pending", "a draw offer is already pending");
    }
    this.drawOffer = side;
    return { ok: true, by: side };
  }

  acceptDraw(userId: string): DrawAcceptSuccess | ActionFailure {
    if (this.status === "finished") {
      return failure("game_over", "game is already over");
    }
    const side = this.sideOf(userId);
    if (!side) {
      return failure("not_participant", "player is not in this game");
    }
    if (this.drawOffer === null) {
      return failure("draw_not_offered", "no draw offer is pending");
    }
    if (this.drawOffer === side) {
      return failure("draw_not_recipient", "only the opponent can accept the draw offer");
    }
    const result = draw(GameEndReason.agreement);
    this.finish(result);
    return { ok: true, result: { ...result } };
  }

  declineDraw(userId: string): DrawDeclineSuccess | ActionFailure {
    if (this.status === "finished") {
      return failure("game_over", "game is already over");
    }
    const side = this.sideOf(userId);
    if (!side) {
      return failure("not_participant", "player is not in this game");
    }
    if (this.drawOffer === null) {
      return failure("draw_not_offered", "no draw offer is pending");
    }
    this.drawOffer = null;
    return { ok: true };
  }

  /**
   * The side to move ran out of time. Pure: the caller (server clock) decides
   * that the flag fell; this only records the result. Per FIDE rules a flag
   * against a lone king is still a loss here (no insufficient-material check).
   */
  flag(side: Side): GameResult | null {
    if (this.status === "finished") return null;
    const result = side === "w" ? blackWin(GameEndReason.timeout) : whiteWin(GameEndReason.timeout);
    this.finish(result);
    return { ...result };
  }

  /** A participant left and did not return within the grace period. */
  abandon(userId: string): GameResult | null {
    if (this.status === "finished") return null;
    const side = this.sideOf(userId);
    if (!side) return null;
    const result =
      side === "w" ? blackWin(GameEndReason.abandonment) : whiteWin(GameEndReason.abandonment);
    this.finish(result);
    return { ...result };
  }

  /** Side to move in the current position. */
  turn(): Side {
    return this.chess.turn();
  }

  /** PGN of the game with standard headers. */
  toPgn(): string {
    const result = this.result?.result ?? "*";
    const headers: [string, string][] = [
      ["Event", "Online game"],
      ["Site", "chess-backend"],
      ["Date", this.startedAt.slice(0, 10).replace(/-/g, ".")],
      ["White", this.white.username],
      ["Black", this.black.username],
      ["Result", result],
      ["TimeControl", `${this.timeControl.initialMs / 1000}+${this.timeControl.incrementMs / 1000}`],
    ];
    const replay = new Chess(this.initialFen);
    const tokens: string[] = [];
    for (const move of this.moves) {
      if (replay.turn() === "w") tokens.push(`${replay.moveNumber()}.`);
      else if (tokens.length === 0) tokens.push(`${replay.moveNumber()}...`);
      tokens.push(replay.move(move.uci).san);
    }
    tokens.push(result);
    const headerBlock = headers.map(([k, v]) => `[${k} "${v.replace(/"/g, "'")}"]`).join("\n");
    return `${headerBlock}\n\n${tokens.join(" ")}\n`;
  }

  /**
   * If the position is a chess terminal, finish the game. Resignation and
   * agreed draws are recorded by their own methods and are left untouched.
   */
  checkTerminalState(): GameResult | null {
    if (this.status === "finished") {
      return this.result ? { ...this.result } : null;
    }

    const turn = this.chess.turn();
    let result: GameResult | null = null;
    if (this.chess.isCheckmate()) {
      result = turn === "w" ? blackWin(GameEndReason.checkmate) : whiteWin(GameEndReason.checkmate);
    } else if (this.chess.isStalemate()) {
      result = draw(GameEndReason.stalemate);
    } else if (this.chess.isInsufficientMaterial()) {
      result = draw(GameEndReason.insufficientMaterial);
    } else if (this.chess.isThreefoldRepetition()) {
      result = draw(GameEndReason.threefoldRepetition);
    } else if (this.chess.isDrawByFiftyMoves()) {
      result = draw(GameEndReason.fiftyMove);
    }

    if (result) {
      this.finish(result);
    }
    return result ? { ...result } : null;
  }

  toSnapshot(): GameSnapshot {
    return {
      id: this.id,
      rated: this.rated,
      white: copyPlayer(this.white),
      black: copyPlayer(this.black),
      timeControl: { ...this.timeControl },
      initialFen: this.initialFen,
      fen: this.chess.fen(),
      ply: this.ply,
      status: this.status,
      result: this.result ? { ...this.result } : null,
      moves: this.moves.map((move) => ({ ...move })),
      drawOffer: this.status === "finished" ? null : this.drawOffer,
      startedAt: this.startedAt,
    };
  }

  toPublicView(): PublicGameView {
    const legalMoves =
      this.status === "active"
        ? this.chess.moves({ verbose: true }).map((move) => toUci(move))
        : [];

    return {
      id: this.id,
      white: copyPlayer(this.white),
      black: copyPlayer(this.black),
      timeControl: { ...this.timeControl },
      fen: this.chess.fen(),
      ply: this.ply,
      turn: this.chess.turn(),
      status: this.status,
      result: this.result ? { ...this.result } : null,
      moves: this.moves.map((move) => ({ ply: move.ply, san: move.san, uci: move.uci })),
      drawOffer: this.status === "finished" ? null : this.drawOffer,
      legalMoves,
      startedAt: this.startedAt,
    };
  }

  private finish(result: GameResult): void {
    this.status = "finished";
    this.result = result;
    this.drawOffer = null;
  }

  private sideOf(userId: string): Side | null {
    if (userId === this.white.id) return "w";
    if (userId === this.black.id) return "b";
    return null;
  }
}

function failure(code: DomainFailure["code"], message: string): DomainFailure {
  return { ok: false, code, message };
}

function copyPlayer(player: Player): Player {
  return { id: player.id, username: player.username };
}

function assertId(value: string, label: string): void {
  if (value.trim().length === 0) {
    throw new Error(`${label} is required`);
  }
}

function assertPlayer(player: Player, label: string): void {
  if (!player || player.id.trim().length === 0 || player.username.trim().length === 0) {
    throw new Error(`${label} id and username are required`);
  }
}

function assertTimeControl(timeControl: TimeControl): void {
  if (!Number.isInteger(timeControl.initialMs) || timeControl.initialMs <= 0) {
    throw new Error("time control initialMs must be a positive integer");
  }
  if (!Number.isInteger(timeControl.incrementMs) || timeControl.incrementMs < 0) {
    throw new Error("time control incrementMs must be a non-negative integer");
  }
}

function assertTimestamp(value: string): void {
  if (Number.isNaN(Date.parse(value))) {
    throw new Error("startedAt must be an ISO timestamp");
  }
}

function safeMove(chess: Chess, notation: string): Move | null {
  try {
    const played = chess.move(notation);
    return played ?? null;
  } catch {
    return null;
  }
}

function toUci(move: Move): string {
  return `${move.from}${move.to}${move.promotion ?? ""}`;
}

function sameMove(recorded: RecordedMove, notation: string): boolean {
  if (notation.length === 0) return false;
  return (
    notation === recorded.uci ||
    notation.toLowerCase() === recorded.uci ||
    notation === recorded.san
  );
}

function missingPromotion(chess: Chess, notation: string): boolean {
  const promotions = chess.moves({ verbose: true }).filter((move) => move.promotion !== undefined);
  if (promotions.length === 0) return false;

  // If there's no '=' separator and the last character is not a valid
  // promotion piece (q/r/b/n), the notation is invalid — treat as missing
  // promotion so the caller returns "illegal_move".
  if (!notation.includes("=") && /[qrbn]$/i.test(notation) === false) {
    return true;
  }

  const uci = /^([a-h][1-8])([a-h][1-8])$/i.exec(notation);
  if (uci?.[1] && uci[2]) {
    const from = uci[1].toLowerCase();
    const to = uci[2].toLowerCase();
    return promotions.some((move) => move.from === from && move.to === to);
  }

  if (notation.includes("=") || /[qrbn]$/i.test(notation)) {
    return false;
  }

  const stripped = notation.toLowerCase();
  return promotions.some(
    (move) => move.san.replace(/=[qrbn][+#]?$/i, "").toLowerCase() === stripped,
  );
}
