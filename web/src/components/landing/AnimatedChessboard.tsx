import { Pause, Play } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { OPERA_GAME } from "../../game/operaGame";
import { START_FEN } from "../../game/position";
import { ChessBoard } from "../chess/ChessBoard";
import { IconButton } from "../ui/IconButton";

const FIRST_MOVE_MS = 1_600;
const MOVE_MS = 1_300;
const MATE_MS = 6_000;

const prefersStillness = (): boolean =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Morphy's Opera Game, played move by move while it's on screen. */
export function AnimatedChessboard() {
  const last = OPERA_GAME.length;
  const [count, setCount] = useState(() => (prefersStillness() ? last : 0));
  const [playing, setPlaying] = useState(() => !prefersStillness());
  const [visible, setVisible] = useState(true);
  const ref = useRef<HTMLElement>(null);

  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setVisible(entry?.isIntersecting ?? true));
    if (ref.current) observer.observe(ref.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!playing || !visible) return;
    const wait = count === 0 ? FIRST_MOVE_MS : count === last ? MATE_MS : MOVE_MS;
    const timer = setTimeout(() => setCount(count === last ? 0 : count + 1), wait);
    return () => clearTimeout(timer);
  }, [count, playing, visible, last]);

  const move = OPERA_GAME[count - 1];
  const number = Math.ceil(count / 2);
  return (
    <figure className="hero-board" ref={ref}>
      {/* Decorative: the caption says what it is. */}
      <div inert>
        <ChessBoard
          fen={move?.fen ?? START_FEN}
          lastMove={move ?? null}
          coordinates={false}
          className="board-deal"
          label="A replay of Paul Morphy's Opera Game"
        />
      </div>
      <div className="hero-chip" aria-hidden="true">
        <span className={`side-dot side-${count % 2 === 1 ? "w" : "b"}`} />
        <span key={count} className="hero-move">
          {move ? `${number}. ${count % 2 === 0 ? "… " : ""}${move.san}` : "White to move"}
        </span>
      </div>
      <figcaption>
        <span>Morphy against the Duke of Brunswick and Count Isouard. Paris Opera, 1858.</span>
        <IconButton label={playing ? "Pause replay" : "Play replay"} onClick={() => setPlaying(!playing)}>
          {playing ? <Pause size={18} /> : <Play size={18} />}
        </IconButton>
      </figcaption>
    </figure>
  );
}
