import type { PieceSymbol } from "chess.js";
import type { Side } from "../../lib/protocol";

export interface TrackedPiece {
  id: number;
  type: PieceSymbol;
  color: Side;
  /** 0-7 from the a-file, and 0-7 from the eighth rank. */
  file: number;
  row: number;
}

export function parsePieces(fen: string): Omit<TrackedPiece, "id">[] {
  const pieces: Omit<TrackedPiece, "id">[] = [];
  (fen.split(" ")[0] ?? "").split("/").forEach((rank, row) => {
    let file = 0;
    for (const char of rank) {
      if (/\d/.test(char)) {
        file += Number(char);
        continue;
      }
      const type = char.toLowerCase() as PieceSymbol;
      pieces.push({ type, color: char === type ? "b" : "w", file, row });
      file += 1;
    }
  });
  return pieces;
}

/**
 * Carry piece identity from one position to the next, so the DOM node that was
 * on e2 slides to e4 instead of vanishing and reappearing.
 */
export function trackPieces(previous: readonly TrackedPiece[], fen: string): TrackedPiece[] {
  const free = new Set(previous);
  let nextId = previous.reduce((max, piece) => Math.max(max, piece.id), -1) + 1;
  const target = parsePieces(fen);
  const ids = new Array<number | undefined>(target.length);

  const claim = (match: (old: TrackedPiece, piece: Omit<TrackedPiece, "id">) => boolean): void => {
    target.forEach((piece, index) => {
      if (ids[index] !== undefined) return;
      let best: TrackedPiece | undefined;
      let distance = Infinity;
      for (const old of free) {
        if (old.color !== piece.color || !match(old, piece)) continue;
        const gap = Math.hypot(old.file - piece.file, old.row - piece.row);
        if (gap < distance) [best, distance] = [old, gap];
      }
      if (!best) return;
      ids[index] = best.id;
      free.delete(best);
    });
  };

  claim((old, piece) => old.type === piece.type && old.file === piece.file && old.row === piece.row);
  claim((old, piece) => old.type === piece.type);
  // A new piece on the last rank next to a vanished pawn is a promotion.
  claim((old, piece) => old.type === "p" && piece.type !== "p" && Math.abs(old.row - piece.row) === 1);

  // A stable order keeps React from moving nodes, which would cut transitions.
  return target
    .map((piece, index) => ({ ...piece, id: ids[index] ?? nextId++ }))
    .sort((a, b) => a.id - b.id);
}
