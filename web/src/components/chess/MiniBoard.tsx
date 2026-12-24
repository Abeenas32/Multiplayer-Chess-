import { memo } from "react";
import { settings } from "../../lib/storage";
import type { Side } from "../../lib/protocol";
import { PieceShape } from "./pieces";
import { parsePieces } from "./trackPieces";

/** A still position as one SVG: far lighter than a full board in lists. */
export const MiniBoard = memo(function MiniBoard({
  fen,
  orientation = "w",
}: {
  fen: string;
  orientation?: Side;
}) {
  const { boardTheme } = settings.use();
  const view = (index: number): number => (orientation === "w" ? index : 7 - index);
  return (
    <svg className="mini-board" viewBox="0 0 360 360" data-theme={boardTheme} aria-hidden="true">
      <rect width="360" height="360" className="mini-light" />
      {Array.from({ length: 32 }, (_, index) => {
        const row = Math.floor(index / 4);
        const column = (index % 4) * 2 + (row % 2 === 0 ? 1 : 0);
        return <rect key={index} x={column * 45} y={row * 45} width="45" height="45" className="mini-dark" />;
      })}
      {parsePieces(fen).map((piece) => (
        <g
          key={`${piece.file}${piece.row}`}
          transform={`translate(${view(piece.file) * 45} ${view(piece.row) * 45})`}
        >
          <PieceShape type={piece.type} color={piece.color} />
        </g>
      ))}
    </svg>
  );
});
