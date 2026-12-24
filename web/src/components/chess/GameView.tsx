import { ArrowDownUp, ChevronFirst, ChevronLast, ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import type { ClockSync } from "../../game/gameReducer";
import { capturedBy, materialBalance, START_FEN, turnOf, type PlayedMove } from "../../game/position";
import type { Side } from "../../lib/protocol";
import { IconButton } from "../ui/IconButton";
import { ChessBoard } from "./ChessBoard";
import { ChessClock } from "./ChessClock";
import { MoveList } from "./MoveList";
import { PlayerPlate } from "./PlayerPlate";

export interface Seat {
  name: string;
  rating?: number | null;
  online?: boolean | null;
}

export interface GameViewProps {
  white: Seat;
  black: Seat;
  line: readonly PlayedMove[];
  /** Whose view to start from. */
  perspective: Side;
  clocks?: ClockSync;
  /** Clocks run and the side to move is marked. */
  running: boolean;
  /** The side this person plays, or null when only watching. */
  playing?: Side | null;
  onMove?: (uci: string) => void;
  status: ReactNode;
  actions?: ReactNode;
  /** Moves shown at first; the latest position by default. */
  initialMoves?: number;
  /** Let arrow keys anywhere on the page step through moves. */
  keyboard?: boolean;
}

export function GameView({
  white,
  black,
  line,
  perspective,
  clocks,
  running,
  playing = null,
  onMove,
  status,
  actions,
  initialMoves,
  keyboard = true,
}: GameViewProps) {
  const [flipped, setFlipped] = useState(false);
  // Null follows the live position; a number looks back at an earlier one.
  const [lookback, setLookback] = useState<number | null>(initialMoves ?? null);
  const [length, setLength] = useState(line.length);
  if (length !== line.length) {
    setLength(line.length);
    setLookback(null);
  }

  const shown = Math.min(lookback ?? line.length, line.length);
  const atLatest = shown === line.length;
  const fen = line[shown - 1]?.fen ?? START_FEN;
  const orientation: Side = flipped ? (perspective === "w" ? "b" : "w") : perspective;
  const turn = turnOf(line.at(-1)?.fen ?? START_FEN);

  const goTo = (count: number): void => {
    const next = Math.max(0, Math.min(line.length, count));
    setLookback(next === line.length ? null : next);
  };

  useEffect(() => {
    if (!keyboard) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      if ((event.target as HTMLElement).closest("input, textarea, [role=dialog], [role=menu]")) return;
      const step = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 : 0;
      if (!step) return;
      event.preventDefault();
      setLookback((current) => {
        const next = Math.max(0, Math.min(line.length, (current ?? line.length) + step));
        return next === line.length ? null : next;
      });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [keyboard, line.length]);

  const balance = materialBalance(fen);
  const played = line.slice(0, shown);
  const plate = (side: Side) => {
    const seat = side === "w" ? white : black;
    const ticking = running && turn === side;
    return (
      <PlayerPlate
        {...seat}
        side={side}
        captured={capturedBy(played, side)}
        lead={side === "w" ? balance : -balance}
        active={ticking}
        clock={clocks && <ChessClock clocks={clocks} side={side} running={ticking} />}
      />
    );
  };

  return (
    <div className="game">
      <div className="game-board">
        {plate(orientation === "w" ? "b" : "w")}
        <ChessBoard
          fen={fen}
          orientation={orientation}
          lastMove={line[shown - 1] ?? null}
          movable={running && atLatest ? playing : null}
          onMove={onMove}
          label={`Chessboard, ${white.name} against ${black.name}`}
        />
        {plate(orientation)}
      </div>
      <aside className="game-side" aria-label="Game details">
        <div className="game-status" role="status">
          {status}
        </div>
        <MoveList line={line} current={shown} onSelect={goTo} />
        <div className="game-nav">
          <IconButton label="First move" disabled={shown === 0} onClick={() => goTo(0)}>
            <ChevronFirst size={20} />
          </IconButton>
          <IconButton label="Previous move" disabled={shown === 0} onClick={() => goTo(shown - 1)}>
            <ChevronLeft size={20} />
          </IconButton>
          <IconButton label="Next move" disabled={atLatest} onClick={() => goTo(shown + 1)}>
            <ChevronRight size={20} />
          </IconButton>
          <IconButton label="Latest move" disabled={atLatest} onClick={() => goTo(line.length)}>
            <ChevronLast size={20} />
          </IconButton>
          <IconButton label="Flip board" onClick={() => setFlipped(!flipped)}>
            <ArrowDownUp size={18} />
          </IconButton>
        </div>
        {actions && <div className="game-actions">{actions}</div>}
      </aside>
    </div>
  );
}
