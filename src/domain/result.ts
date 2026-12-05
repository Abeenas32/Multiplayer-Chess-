import type { Side } from "./types.js";

export const GameResultCode = {
  whiteWin: "1-0",
  blackWin: "0-1",
  draw: "1/2-1/2",
} as const;

export type GameResultCode = (typeof GameResultCode)[keyof typeof GameResultCode];

export const GameEndReason = {
  checkmate: "checkmate",
  resignation: "resignation",
  timeout: "timeout",
  abandonment: "abandonment",
  agreement: "agreement",
  stalemate: "stalemate",
  insufficientMaterial: "insufficient_material",
  threefoldRepetition: "threefold_repetition",
  fiftyMove: "fifty_move",
} as const;

export type GameEndReason = (typeof GameEndReason)[keyof typeof GameEndReason];

export interface GameResult {
  result: GameResultCode;
  reason: GameEndReason;
  /** Null when the game is drawn. */
  winner: Side | null;
}

const REASONS = new Set<string>(Object.values(GameEndReason));

export function whiteWin(reason: GameEndReason): GameResult {
  return { result: GameResultCode.whiteWin, reason, winner: "w" };
}

export function blackWin(reason: GameEndReason): GameResult {
  return { result: GameResultCode.blackWin, reason, winner: "b" };
}

export function draw(reason: GameEndReason): GameResult {
  return { result: GameResultCode.draw, reason, winner: null };
}

export function isGameResult(value: unknown): value is GameResult {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  const code = record["result"];
  const reason = record["reason"];
  const winner = record["winner"];
  if (typeof reason !== "string" || !REASONS.has(reason)) return false;
  if (code === GameResultCode.whiteWin && winner === "w") return true;
  if (code === GameResultCode.blackWin && winner === "b") return true;
  if (code === GameResultCode.draw && winner === null) return true;
  return false;
}
