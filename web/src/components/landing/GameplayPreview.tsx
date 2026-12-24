import { OPERA_GAME } from "../../game/operaGame";
import { GameView } from "../chess/GameView";

/** The real game screen, loaded with a historic game. Clocks are illustrative. */
const CLOCKS = { whiteMs: 134_000, blackMs: 47_000, at: 0 };

export function GameplayPreview() {
  return (
    <section id="preview" className="preview">
      <div className="preview-head">
        <h2>This is the actual board</h2>
        <p>Step through the moves, flip it, and get a feel for it. Your own games look the same.</p>
      </div>
      <GameView
        white={{ name: "Paul Morphy" }}
        black={{ name: "Duke and Count" }}
        line={OPERA_GAME}
        perspective="w"
        clocks={CLOCKS}
        running={false}
        initialMoves={23}
        keyboard={false}
        status={<strong>Paul Morphy won by checkmate</strong>}
      />
    </section>
  );
}
