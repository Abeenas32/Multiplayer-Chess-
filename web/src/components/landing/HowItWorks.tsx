import type { ReactNode } from "react";
import { OPERA_GAME } from "../../game/operaGame";
import { KnightSearch } from "../chess/KnightSearch";
import { MiniBoard } from "../chess/MiniBoard";

const LAST_TURNS = [14, 15, 16];

const STEPS: { title: string; text: string; art: ReactNode }[] = [
  {
    title: "Find an opponent",
    text: "Pick a time control. You're paired as soon as someone suitable is waiting.",
    art: <KnightSearch />,
  },
  {
    title: "Play your game",
    text: "Drag, tap, or use the keyboard. Legal moves are marked if you want them.",
    art: <MiniBoard fen={OPERA_GAME[16]!.fen} />,
  },
  {
    title: "Improve your skills",
    text: "Go back through the game and find the move that decided it.",
    art: (
      <ol className="step-moves">
        {LAST_TURNS.map((turn) => (
          <li key={turn}>
            <span>{turn + 1}.</span>
            <span>{OPERA_GAME[turn * 2]?.san}</span>
            <span>{OPERA_GAME[turn * 2 + 1]?.san}</span>
          </li>
        ))}
      </ol>
    ),
  },
];

export function HowItWorks() {
  return (
    <section id="how-it-works" className="how">
      <h2>From queue to checkmate</h2>
      <ol className="steps">
        {STEPS.map(({ title, text, art }, index) => (
          <li key={title}>
            <div className="step-art" aria-hidden="true">
              {art}
            </div>
            <h3>
              {index + 1}. {title}
            </h3>
            <p>{text}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}
