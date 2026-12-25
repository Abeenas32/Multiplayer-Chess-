import type { GameResult } from "./result.js";

export type Side = "w" | "b";

export type GameStatus = "active" | "finished";

export interface Player {
  id: string;
  username: string;
}

export interface TimeControl {
  initialMs: number;
  incrementMs: number;
}

export interface RecordedMove {
  ply: number;
  san: string;
  uci: string;
  fen: string;
}

export interface CreateGameInput {
  id: string;
  white: Player;
  black: Player;
  timeControl: TimeControl;
  /** ISO-8601. Wall clock is only a timestamp; clocks themselves are not derived here. */
  startedAt?: string;
  fen?: string;
  /** Defaults to true. */
  rated?: boolean;
}

export interface GameSnapshot {
  id: string;
  rated: boolean;
  white: Player;
  black: Player;
  timeControl: TimeControl;
  initialFen: string;
  fen: string;
  ply: number;
  status: GameStatus;
  result: GameResult | null;
  moves: RecordedMove[];
  drawOffer: Side | null;
  startedAt: string;
}

export interface PublicMove {
  ply: number;
  san: string;
  uci: string;
}

/** Full authoritative view sent on join / reconnect. Clocks arrive with the clock domain. */
export interface PublicGameView {
  id: string;
  white: Player;
  black: Player;
  timeControl: TimeControl;
  fen: string;
  ply: number;
  turn: Side;
  status: GameStatus;
  result: GameResult | null;
  moves: PublicMove[];
  drawOffer: Side | null;
  legalMoves: string[];
  startedAt: string;
}

export interface MoveCommand {
  userId: string;
  move: string;
  ply: number;
}

export type DomainCode =
  | "illegal_move"
  | "wrong_turn"
  | "stale_ply"
  | "ply_mismatch"
  | "not_participant"
  | "game_over"
  | "promotion_required"
  | "draw_not_offered"
  | "draw_not_recipient"
  | "draw_already_pending";

export interface DomainFailure {
  ok: false;
  code: DomainCode;
  message: string;
}

export interface AppliedMove {
  ok: true;
  duplicate: boolean;
  ply: number;
  san: string;
  uci: string;
  fen: string;
  result: GameResult | null;
}

export interface ResignSuccess {
  ok: true;
  result: GameResult;
}

export interface DrawOfferSuccess {
  ok: true;
  by: Side;
}

export interface DrawAcceptSuccess {
  ok: true;
  result: GameResult;
}

export interface DrawDeclineSuccess {
  ok: true;
}
