import { Copy, Download } from "lucide-react";
import { useMemo } from "react";
import { Link } from "react-router";
import { GameView } from "../components/chess/GameView";
import { Button } from "../components/ui/Button";
import { useToast } from "../components/ui/toastContext";
import type { FinishedGame } from "../lib/api";
import { playersOf, REASONS, timeControlName, winnerOf } from "../lib/format";
import { replay } from "./position";

export function ReviewGame({ game, userId }: { game: FinishedGame; userId: string }) {
  const toast = useToast();
  const line = useMemo(() => replay(game.moves.map((move) => move.uci)), [game]);
  const players = playersOf(game);
  const winner = winnerOf(game.result);
  const reason = game.resultReason ? ` ${REASONS[game.resultReason]}` : "";
  const { pgn } = game;

  const download = (text: string): void => {
    const url = URL.createObjectURL(new Blob([text], { type: "application/x-chess-pgn" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `game-${game.id}.pgn`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <GameView
      white={{ name: players.white }}
      black={{ name: players.black }}
      line={line}
      perspective={game.blackId === userId ? "b" : "w"}
      running={false}
      status={
        <>
          <strong>
            {winner === null ? "Draw" : `${winner === "w" ? players.white : players.black} won`}
            {reason}
          </strong>
          <span className="muted">
            {timeControlName(game.timeControl)}
            {!game.rated && ", unrated"}
          </span>
          <span className="review-links">
            <Link to={`/profile/${game.whiteId}`}>{players.white}</Link>
            <Link to={`/profile/${game.blackId}`}>{players.black}</Link>
          </span>
        </>
      }
      actions={
        pgn && (
          <>
            <Button icon={<Download size={18} aria-hidden="true" />} onClick={() => download(pgn)}>
              Download PGN
            </Button>
            <Button
              icon={<Copy size={18} aria-hidden="true" />}
              onClick={() =>
                void navigator.clipboard.writeText(pgn).then(
                  () => toast("PGN copied"),
                  () => toast("Your browser blocked copying. Download the PGN instead."),
                )
              }
            >
              Copy PGN
            </Button>
          </>
        )
      }
    />
  );
}
