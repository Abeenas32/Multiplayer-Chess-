import { memo } from "react";
import type { PieceSymbol } from "chess.js";
import type { Side } from "../../lib/protocol";

/** Original piece set, drawn on a 45x45 grid. `detail` is the inner line work. */
const SHAPES: Record<PieceSymbol, { body: string; detail?: string }> = {
  p: {
    body: "M22.5 8a5.2 5.2 0 0 1 3.4 9.2c1.5.5 2.5 1.4 2.9 2.6h-3.1c.5 5 2.6 8.3 5.3 11.7H14c2.7-3.4 4.8-6.7 5.3-11.7h-3.1c.4-1.2 1.4-2.1 2.9-2.6A5.2 5.2 0 0 1 22.5 8zM12 34.5h21c1 0 1.5.7 1.5 1.7V39h-24v-2.8c0-1 .5-1.7 1.5-1.7z",
  },
  r: {
    body: "M12 8.5h5v3.2h3.2V8.5h4.6v3.2H28V8.5h5v7.3l-3.2 3v9.7l2 3H13.2l2-3v-9.7l-3.2-3zM11 34.5h23c1 0 1.5.7 1.5 1.7V39h-26v-2.8c0-1 .5-1.7 1.5-1.7z",
    detail: "M15.2 18.8h14.6M15.2 28.5h14.6",
  },
  n: {
    body: "M13.5 31.5c0-6 5.8-8.3 6.6-13-1.9.4-3.2 1.9-5 3.1-1.7 1.1-4 .6-4.8-1.2-.4-1 0-2 .7-2.9l4.3-5.8c.4-2 1.4-3.5 2.9-4.5l-.3-3.5 4.4 2.9c7.7.8 11.9 7 11.9 15.3 0 3.6-.6 6.7-1.5 9.6zM11 34.5h23c1 0 1.5.7 1.5 1.7V39h-26v-2.8c0-1 .5-1.7 1.5-1.7z",
    detail: "M18.3 12.9h.1M24.5 10.5c3.5 1.9 5.3 6 5.2 11.5",
  },
  b: {
    body: "M22.5 5a2.3 2.3 0 0 1 1.5 4c4.4 3.3 6.9 6.7 6.9 10.4 0 3-1.7 5.2-4.2 6.3l1.5 5.8H16.8l1.5-5.8c-2.5-1.1-4.2-3.3-4.2-6.3 0-3.7 2.5-7.1 6.9-10.4a2.3 2.3 0 0 1 1.5-4zM12 34.5h21c1 0 1.5.7 1.5 1.7V39h-24v-2.8c0-1 .5-1.7 1.5-1.7z",
    detail: "M26.3 12.5l-4.3 6M18.3 25.7h8.4",
  },
  q: {
    body: "M8.5 10.5a2 2 0 1 1 1.7 2l4.3 7.3 1.2-10a2 2 0 1 1 2 0l4 8.7.8.1.8-.1 4-8.7a2 2 0 1 1 2 0l1.2 10 4.3-7.3a2 2 0 1 1 1.7.9l-4.2 14.6 1 3.5H11.7l1-3.5zM11 34.5h23c1 0 1.5.7 1.5 1.7V39h-26v-2.8c0-1 .5-1.7 1.5-1.7z",
    detail: "M12.9 27.5h19.2",
  },
  k: {
    body: "M21 4h3v2.7h2.8v2.9H24v3.2c1.9-1.3 4.2-1.7 6.5-1.1 4.7 1.2 6.5 6.3 4 10.5l-3.2 5.3.5 4H13.2l.5-4-3.2-5.3c-2.5-4.2-.7-9.3 4-10.5 2.3-.6 4.6-.2 6.5 1.1V9.6h-2.8V6.7H21zM11 34.5h23c1 0 1.5.7 1.5 1.7V39h-26v-2.8c0-1 .5-1.7 1.5-1.7z",
    detail: "M22.5 14.5v12.8M13.9 27.5h17.2",
  },
};

export const PIECE_NAMES: Record<PieceSymbol, string> = {
  p: "pawn",
  n: "knight",
  b: "bishop",
  r: "rook",
  q: "queen",
  k: "king",
};

export const PieceShape = memo(function PieceShape({ type, color }: { type: PieceSymbol; color: Side }) {
  const { body, detail } = SHAPES[type];
  return (
    <g className={`piece-${color}`}>
      <path className="piece-body" d={body} />
      {detail && <path className="piece-detail" d={detail} />}
    </g>
  );
});

export const Piece = memo(function Piece({ type, color }: { type: PieceSymbol; color: Side }) {
  return (
    <svg viewBox="0 0 45 45" className="piece-svg" aria-hidden="true">
      <PieceShape type={type} color={color} />
    </svg>
  );
});
