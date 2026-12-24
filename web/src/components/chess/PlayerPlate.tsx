import type { PieceSymbol } from "chess.js";
import type { ReactNode } from "react";
import type { Side } from "../../lib/protocol";
import { Avatar } from "../ui/Avatar";
import { Piece, PIECE_NAMES } from "./pieces";

export function PlayerPlate({
  name,
  side,
  rating,
  captured,
  lead,
  active,
  online,
  clock,
}: {
  name: string;
  side: Side;
  rating?: number | null;
  captured: PieceSymbol[];
  /** Points of material ahead, shown when positive. */
  lead: number;
  active: boolean;
  /** Undefined hides it; null means the server hasn't said. */
  online?: boolean | null;
  clock?: ReactNode;
}) {
  const spoken = captured.map((type) => PIECE_NAMES[type]).join(", ");
  return (
    <div className={`plate ${active ? "active" : ""}`}>
      <Avatar name={name} />
      <div className="plate-main">
        <div className="plate-name">
          <span className={`side-dot side-${side}`} role="img" aria-label={side === "w" ? "White" : "Black"} />
          <span className="truncate">{name}</span>
          {rating != null && <span className="muted">{rating}</span>}
          {online === false && <span className="offline">Disconnected</span>}
          {online === true && <span className="online" role="img" aria-label="Connected" />}
        </div>
        <div className="captured">
          {spoken && <span className="sr-only">Captured: {spoken}</span>}
          {captured.map((type, index) => (
            <Piece key={index} type={type} color={side === "w" ? "b" : "w"} />
          ))}
          {lead > 0 && <span className="lead">+{lead}</span>}
        </div>
      </div>
      {clock}
    </div>
  );
}
