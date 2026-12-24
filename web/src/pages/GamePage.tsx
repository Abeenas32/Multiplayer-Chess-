import { useQuery } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { useLocation, useParams } from "react-router";
import { ButtonLink } from "../components/ui/Button";
import { EmptyState, ErrorState } from "../components/ui/States";
import { LiveGame } from "../game/LiveGame";
import { ReviewGame } from "../game/ReviewGame";
import { fetchGame, useFinishedGame } from "../lib/api";
import { ApiError } from "../lib/http";
import { useUserId } from "../lib/session";

export default function GamePage() {
  const { gameId = "" } = useParams();
  return <GameLoader key={gameId} gameId={gameId} />;
}

/**
 * Ask REST first: a finished game needs no socket, and opening one here would
 * disconnect a live game in another tab. A 404 means it may still be running.
 */
function GameLoader({ gameId }: { gameId: string }) {
  const userId = useUserId()!;
  const knownLive = Boolean((useLocation().state as { live?: boolean } | null)?.live);
  const [ended, setEnded] = useState(false);
  const finished = useFinishedGame(gameId, !knownLive);
  const onGone = useCallback(() => setEnded(true), []);

  if (ended) return <JustEnded gameId={gameId} userId={userId} />;
  if (finished.data) return <ReviewGame game={finished.data} userId={userId} />;
  if (knownLive || (finished.error instanceof ApiError && finished.error.status === 404)) {
    return <LiveGame gameId={gameId} userId={userId} onGone={onGone} />;
  }
  if (finished.error instanceof ApiError && finished.error.status === 400) return <Missing />;
  if (finished.isError) {
    return <ErrorState error={finished.error} onRetry={() => void finished.refetch()} />;
  }
  return <div className="page-loading" role="status" aria-label="Loading game" />;
}

/** It ended while we were away, and may still be on its way to the database. */
function JustEnded({ gameId, userId }: { gameId: string; userId: string }) {
  const game = useQuery({
    queryKey: ["game", gameId, "ended"],
    queryFn: () => fetchGame(gameId),
    retry: 3,
    retryDelay: 700,
  });
  if (game.data) return <ReviewGame game={game.data} userId={userId} />;
  if (game.isError) return <Missing />;
  return <div className="page-loading" role="status" aria-label="Loading game" />;
}

function Missing() {
  return (
    <div className="page">
      <EmptyState title="We can't find that game">
        <p className="muted">The link may be wrong, or the game was never saved.</p>
        <ButtonLink variant="primary" to="/play">
          Play a new game
        </ButtonLink>
      </EmptyState>
    </div>
  );
}
