import { Chess, type PieceSymbol, type Square } from "chess.js";
import type { Side } from "../lib/protocol";

export interface PlayedMove {
  san: string;
  uci: string;
  from: Square;
  to: Square;
  fen: string;
  captured: PieceSymbol | null;
}

export const START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

/** Play a UCI or SAN move on a position; null if it is illegal there. */
export function play(fen: string, move: string): PlayedMove | null {
  const chess = new Chess(fen);
  try {
    const played = chess.move(move);
    return {
      // The server strips + and # from SAN; chess.js puts them back.
      san: played.san,
      uci: played.from + played.to + (played.promotion ?? ""),
      from: played.from,
      to: played.to,
      fen: chess.fen(),
      captured: played.captured ?? null,
    };
  } catch {
    return null;
  }
}

export function replay(moves: readonly string[]): PlayedMove[] {
  const line: PlayedMove[] = [];
  let fen = START_FEN;
  for (const move of moves) {
    const played = play(fen, move);
    if (!played) break;
    line.push(played);
    fen = played.fen;
  }
  return line;
}

export const turnOf = (fen: string): Side => (fen.split(" ")[1] === "b" ? "b" : "w");

const VALUES: Record<PieceSymbol, number> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

/** What `side` has captured, most valuable first. */
export function capturedBy(line: readonly PlayedMove[], side: Side): PieceSymbol[] {
  return line
    .filter((move, index) => move.captured && (index % 2 === 0 ? "w" : "b") === side)
    .map((move) => move.captured!)
    .sort((a, b) => VALUES[b] - VALUES[a]);
}

/** Material balance from white's point of view (counts promotions). */
export function materialBalance(fen: string): number {
  let balance = 0;
  for (const char of fen.split(" ")[0] ?? "") {
    const value = VALUES[char.toLowerCase() as PieceSymbol];
    if (value) balance += char === char.toLowerCase() ? -value : value;
  }
  return balance;
}
