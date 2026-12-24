import type { PieceSymbol } from "chess.js";
import { useEffect, useRef } from "react";
import type { Side } from "../../lib/protocol";
import { Piece, PIECE_NAMES } from "./pieces";

const CHOICES: PieceSymbol[] = ["q", "n", "r", "b"];

export function PromotionPicker({
  color,
  column,
  fromTop,
  onPick,
  onCancel,
}: {
  color: Side;
  column: number;
  fromTop: boolean;
  onPick: (piece: PieceSymbol) => void;
  onCancel: () => void;
}) {
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => first.current?.focus(), []);

  return (
    <div className="promotion">
      <button type="button" className="promotion-backdrop" aria-label="Cancel promotion" onClick={onCancel} />
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- Escape closes the dialog */}
      <div
        role="dialog"
        aria-label="Promote pawn to"
        className="promotion-choices"
        style={{ left: `${column * 12.5}%`, [fromTop ? "top" : "bottom"]: 0 }}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Escape") onCancel();
        }}
      >
        {CHOICES.map((piece, index) => (
          <button
            key={piece}
            ref={index === 0 ? first : undefined}
            type="button"
            aria-label={PIECE_NAMES[piece]}
            onClick={() => onPick(piece)}
          >
            <Piece type={piece} color={color} />
          </button>
        ))}
      </div>
    </div>
  );
}
