import { Link } from "react-router";
import type { GameSummary } from "../../lib/api";
import { outcomeFor, playersOf, REASONS, relativeDate, timeControlName } from "../../lib/format";
import { MiniBoard } from "../chess/MiniBoard";

export function GameRow({ game, userId }: { game: GameSummary; userId: string }) {
  const side = game.whiteId === userId ? "w" : "b";
  const players = playersOf(game);
  const outcome = outcomeFor(game.result, side);
  const moves = Math.ceil((game.moveCount ?? game.moves?.length ?? 0) / 2);
  return (
    <li>
      <Link to={`/game/${game.id}`} className="game-row">
        {game.finalFen && <MiniBoard fen={game.finalFen} orientation={side} />}
        <span className="game-row-main">
          <span className="truncate">{side === "w" ? players.black : players.white}</span>
          <span className="muted">
            <span className={`outcome outcome-${outcome.toLowerCase()}`}>{outcome}</span>{" "}
            {game.resultReason && REASONS[game.resultReason]}
          </span>
        </span>
        <span className="game-row-meta muted">
          <span>
            {timeControlName(game.timeControl)}
            {!game.rated && ", unrated"}
          </span>
          <span>
            {moves} {moves === 1 ? "move" : "moves"}
          </span>
        </span>
        {game.endedAt && <time dateTime={game.endedAt}>{relativeDate(game.endedAt)}</time>}
      </Link>
    </li>
  );
}
