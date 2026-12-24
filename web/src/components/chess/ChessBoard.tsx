import { Chess, type PieceSymbol, type Square } from "chess.js";
import {
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import type { Side } from "../../lib/protocol";
import { settings } from "../../lib/storage";
import { Piece, PIECE_NAMES } from "./pieces";
import { PromotionPicker } from "./PromotionPicker";
import { trackPieces } from "./trackPieces";

const FILES = "abcdefgh";
const DRAG_THRESHOLD_PX = 4;

const squareAt = (file: number, row: number): Square => `${FILES[file]}${8 - row}` as Square;
const fileOf = (square: string): number => FILES.indexOf(square[0]!);
const rowOf = (square: string): number => 8 - Number(square[1]);

interface Drag {
  from: Square;
  startX: number;
  startY: number;
  /** Pointer position measured in squares from the board's top left. */
  column: number;
  row: number;
  moved: boolean;
  /** It was already selected, so a plain click should deselect it. */
  toggles: boolean;
}

export interface ChessBoardProps {
  fen: string;
  orientation?: Side;
  lastMove?: { from: Square; to: Square } | null;
  /** The side this person may move right now; null makes the board read-only. */
  movable?: Side | null;
  onMove?: (uci: string) => void;
  label: string;
  className?: string;
  /** Overrides the saved preference, for decorative boards. */
  coordinates?: boolean;
}

export function ChessBoard({
  fen,
  orientation = "w",
  lastMove,
  movable = null,
  onMove,
  label,
  className = "",
  coordinates,
}: ChessBoardProps) {
  const prefs = settings.use();
  const showCoordinates = coordinates ?? prefs.coordinates;
  const boardRef = useRef<HTMLDivElement>(null);
  const [tracked, setTracked] = useState(() => ({ fen, pieces: trackPieces([], fen) }));
  const [selected, setSelected] = useState<Square | null>(null);
  const [cursor, setCursor] = useState<Square>(orientation === "w" ? "e2" : "e7");
  const [drag, setDrag] = useState<Drag | null>(null);
  const [dropped, setDropped] = useState<Square | null>(null);
  const [promotion, setPromotion] = useState<{ from: Square; to: Square } | null>(null);

  if (tracked.fen !== fen) {
    setTracked({ fen, pieces: trackPieces(tracked.pieces, fen) });
    setSelected(null);
    setDrag(null);
    setPromotion(null);
  }

  const chess = useMemo(() => new Chess(fen), [fen]);
  const checked = useMemo(
    () => (chess.isCheck() ? chess.findPiece({ type: "k", color: chess.turn() })[0] : undefined),
    [chess],
  );
  const canMove = movable !== null && chess.turn() === movable;
  const active = canMove ? selected : null;
  const targets = useMemo(
    () => new Set(active ? chess.moves({ square: active, verbose: true }).map((move) => move.to) : []),
    [chess, active],
  );

  const view = (index: number): number => (orientation === "w" ? index : 7 - index);
  const owns = (square: Square): boolean => canMove && chess.get(square)?.color === movable;

  const attempt = (from: Square, to: Square): void => {
    setSelected(null);
    const promotes = chess.get(from)?.type === "p" && (to[1] === "8" || to[1] === "1");
    if (!promotes) onMove?.(from + to);
    else if (prefs.autoQueen) onMove?.(`${from}${to}q`);
    else setPromotion({ from, to });
  };

  const activate = (square: Square): void => {
    setDropped(null);
    if (active && targets.has(square)) attempt(active, square);
    else setSelected(owns(square) && active !== square ? square : null);
  };

  const locate = (event: PointerEvent): { column: number; row: number } => {
    const box = boardRef.current!.getBoundingClientRect();
    return {
      column: ((event.clientX - box.left) / box.width) * 8,
      row: ((event.clientY - box.top) / box.height) * 8,
    };
  };

  const squareUnder = (event: PointerEvent): Square | null => {
    const at = locate(event);
    const [column, row] = [Math.floor(at.column), Math.floor(at.row)];
    if (column < 0 || column > 7 || row < 0 || row > 7) return null;
    return squareAt(view(column), view(row));
  };

  const onPointerDown = (event: PointerEvent): void => {
    if (!canMove || promotion || event.button !== 0 || !event.isPrimary) return;
    const square = squareUnder(event);
    if (!square) return;
    if (!owns(square)) {
      activate(square);
      return;
    }
    boardRef.current?.setPointerCapture(event.pointerId);
    setDrag({
      from: square,
      startX: event.clientX,
      startY: event.clientY,
      ...locate(event),
      moved: false,
      toggles: active === square,
    });
    setDropped(null);
    setSelected(square);
    setCursor(square);
  };

  const onPointerMove = (event: PointerEvent): void => {
    if (!drag || !event.isPrimary) return;
    const distance = Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY);
    if (drag.moved || distance > DRAG_THRESHOLD_PX) {
      setDrag({ ...drag, ...locate(event), moved: true });
    }
  };

  const onPointerUp = (event: PointerEvent): void => {
    if (!drag || !event.isPrimary) return;
    setDrag(null);
    if (!drag.moved) {
      if (drag.toggles) setSelected(null);
      return;
    }
    const target = squareUnder(event);
    if (!target || !targets.has(target)) return;
    // It is already under the pointer: skip the slide from its old square.
    setDropped(target);
    attempt(drag.from, target);
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (event.key === "Escape") setSelected(null);
    if (!step) return;
    event.preventDefault();
    event.stopPropagation(); // the page uses arrow keys to step through moves
    const sign = orientation === "w" ? 1 : -1;
    const clamp = (value: number) => Math.min(7, Math.max(0, value));
    const next = squareAt(
      clamp(fileOf(cursor) + step[0]! * sign),
      clamp(rowOf(cursor) + step[1]! * sign),
    );
    setCursor(next);
    boardRef.current?.querySelector<HTMLElement>(`[data-square="${next}"]`)?.focus();
  };

  const describe = (square: Square): string => {
    const piece = chess.get(square);
    const parts: string[] = [square];
    if (piece) parts.push(`${piece.color === "w" ? "white" : "black"} ${PIECE_NAMES[piece.type]}`);
    if (square === checked) parts.push("in check");
    if (targets.has(square)) parts.push("legal move");
    return parts.join(", ");
  };

  const pieceStyle = (piece: { file: number; row: number }, index: number): CSSProperties => {
    const style = { "--i": index } as CSSProperties;
    if (drag?.moved && squareAt(piece.file, piece.row) === drag.from) {
      const [x, y] = [drag.column - 0.5, drag.row - 0.5];
      return { ...style, transform: `translate(${x * 100}%, ${y * 100}%) scale(1.12)` };
    }
    return { ...style, transform: `translate(${view(piece.file) * 100}%, ${view(piece.row) * 100}%)` };
  };

  return (
    <div
      ref={boardRef}
      className={`board ${canMove ? "is-live" : ""} ${prefs.animations ? "" : "no-anim"} ${className}`}
      data-theme={prefs.boardTheme}
      data-fen={fen}
      role="grid"
      aria-label={label}
      tabIndex={-1}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => setDrag(null)}
      onKeyDown={onKeyDown}
    >
      {Array.from({ length: 8 }, (_, row) => (
        <div key={row} role="row" className="board-row">
          {Array.from({ length: 8 }, (_, column) => {
            const file = view(column);
            const rank = view(row);
            const square = squareAt(file, rank);
            const classes = [
              "square",
              (file + rank) % 2 === 0 ? "light" : "dark",
              (lastMove?.from === square || lastMove?.to === square) && "last",
              active === square && "selected",
              checked === square && "check",
              prefs.legalMoves && targets.has(square) && (chess.get(square) ? "capture" : "target"),
            ];
            return (
              <button
                key={square}
                type="button"
                role="gridcell"
                data-square={square}
                className={classes.filter(Boolean).join(" ")}
                aria-label={describe(square)}
                aria-selected={active === square}
                tabIndex={movable !== null && cursor === square ? 0 : -1}
                // Pointers are handled above; detail 0 is a keyboard or
                // screen-reader click.
                onClick={(event) => event.detail === 0 && activate(square)}
              >
                {showCoordinates && column === 0 && <span className="coord rank">{8 - rank}</span>}
                {showCoordinates && row === 7 && <span className="coord file">{FILES[file]}</span>}
              </button>
            );
          })}
        </div>
      ))}
      <div className="pieces" aria-hidden="true">
        {tracked.pieces.map((piece, index) => {
          const square = squareAt(piece.file, piece.row);
          const lifted = drag?.moved && drag.from === square;
          return (
            <div
              key={piece.id}
              className={`piece ${lifted ? "lifted" : ""} ${dropped === square ? "placed" : ""}`}
              style={pieceStyle(piece, index)}
            >
              <Piece type={piece.type} color={piece.color} />
            </div>
          );
        })}
      </div>
      {promotion && movable && (
        <PromotionPicker
          color={movable}
          column={view(fileOf(promotion.to))}
          fromTop={view(rowOf(promotion.to)) === 0}
          onPick={(piece: PieceSymbol) => {
            setPromotion(null);
            onMove?.(`${promotion.from}${promotion.to}${piece}`);
          }}
          onCancel={() => setPromotion(null)}
        />
      )}
    </div>
  );
}
