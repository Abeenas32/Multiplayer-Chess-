import type { FinishedGame } from "../../lib/api";
import { outcomeFor } from "../../lib/format";

/** The API has no lifetime totals, so this says exactly which games it counts. */
export function RecordBar({ games, userId }: { games: FinishedGame[]; userId: string }) {
  const count = { Won: 0, Drew: 0, Lost: 0 };
  for (const game of games) count[outcomeFor(game.result, game.whiteId === userId ? "w" : "b")] += 1;
  return (
    <div className="record">
      <p className="muted">{games.length === 1 ? "Your last game" : `Your last ${games.length} games`}</p>
      <div className="record-bar" aria-hidden="true">
        <span className="won" style={{ flexGrow: count.Won }} />
        <span className="drew" style={{ flexGrow: count.Drew }} />
        <span className="lost" style={{ flexGrow: count.Lost }} />
      </div>
      <p>
        {count.Won} won, {count.Drew} drawn, {count.Lost} lost
      </p>
    </div>
  );
}
