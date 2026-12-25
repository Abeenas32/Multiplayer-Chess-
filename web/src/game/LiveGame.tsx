import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Flag, Handshake } from "lucide-react";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { GameView } from "../components/chess/GameView";
import { ConnectionNotice } from "../components/layout/ConnectionNotice";
import { FriendButton } from "../components/social/FriendButton";
import { Button, ButtonLink } from "../components/ui/Button";
import { Dialog } from "../components/ui/Dialog";
import { EmptyState } from "../components/ui/States";
import { fetchUser, useUser } from "../lib/api";
import { bucketOf, REASONS } from "../lib/format";
import type { GameResult, Side } from "../lib/protocol";
import { visibleLine, lastFen } from "./gameReducer";
import { turnOf } from "./position";
import { useLiveGame } from "./useLiveGame";

export function LiveGame({
  gameId,
  userId,
  onGone,
}: {
  gameId: string;
  userId: string;
  onGone: () => void;
}) {
  const { game, opponentOnline, problem, move, command } = useLiveGame(gameId, userId);
  const [resigning, setResigning] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const white = useUser(game?.white.id ?? null);
  const black = useUser(game?.black.id ?? null);

  useEffect(() => {
    if (problem === "gone") onGone();
  }, [problem, onGone]);

  if (problem === "not_participant") {
    return (
      <div className="page">
        <EmptyState title="This game is still being played">
          <p className="muted">Only its two players can see it now. Come back once it's finished.</p>
          <ButtonLink variant="primary" to="/play">
            Play your own game
          </ButtonLink>
        </EmptyState>
      </div>
    );
  }
  if (!game) {
    return (
      <>
        <ConnectionNotice />
        <div className="page-loading" role="status" aria-label="Joining game" />
      </>
    );
  }

  const me: Side = game.white.id === userId ? "w" : "b";
  const opponent = me === "w" ? game.black : game.white;
  const line = visibleLine(game);
  const myTurn = turnOf(lastFen(line)) === me;
  const bucket = bucketOf(game.timeControl);
  const { result, drawOffer } = game;
  const offered = drawOffer !== null && drawOffer !== me;

  return (
    <>
      {!result && <ConnectionNotice />}
      <GameView
        white={{
          name: game.white.username,
          rating: bucket && white.data?.ratings[bucket]?.rating,
          online: me === "b" && !result ? opponentOnline : undefined,
        }}
        black={{
          name: game.black.username,
          rating: bucket && black.data?.ratings[bucket]?.rating,
          online: me === "w" && !result ? opponentOnline : undefined,
        }}
        line={line}
        perspective={me}
        clocks={game.clocks}
        running={!result}
        playing={me}
        onMove={move}
        status={
          result ? (
            <strong>{headline(result, me)}</strong>
          ) : (
            <>
              <strong>{myTurn ? "Your move" : `${opponent.username} to move`}</strong>
              {opponentOnline === false && (
                <span className="muted">
                  Your opponent disconnected. They have 30 seconds to come back before they lose.
                </span>
              )}
            </>
          )
        }
        actions={
          result ? (
            <NewGameButton bucket={bucket} />
          ) : offered ? (
            <div className="draw-offer" role="alert">
              <p>{opponent.username} offers a draw</p>
              <Button variant="primary" onClick={() => command("game.draw.accept")}>
                Accept draw
              </Button>
              <Button onClick={() => command("game.draw.decline")}>Decline</Button>
            </div>
          ) : (
            <>
              <Button
                icon={<Handshake size={18} aria-hidden="true" />}
                disabled={drawOffer === me}
                onClick={() => command("game.draw.offer")}
              >
                {drawOffer === me ? "Draw offered" : "Offer draw"}
              </Button>
              <Button icon={<Flag size={18} aria-hidden="true" />} onClick={() => setResigning(true)}>
                Resign
              </Button>
            </>
          )
        }
      />
      <Dialog
        open={resigning && !result}
        onClose={() => setResigning(false)}
        title="Resign this game?"
        description={`${opponent.username} wins${game.rated ? ", and your rating is updated" : ""}.`}
      >
        <Button
          variant="danger"
          onClick={() => {
            command("game.resign");
            setResigning(false);
          }}
        >
          Resign
        </Button>
        <Button onClick={() => setResigning(false)}>Keep playing</Button>
      </Dialog>
      {result && (
        <Dialog
          open={!dismissed}
          onClose={() => setDismissed(true)}
          title={headline(result, me)}
          description={game.rated ? <RatingResult gameId={gameId} userId={userId} /> : <UnratedResult />}
        >
          <NewGameButton bucket={bucket} />
          <Button onClick={() => setDismissed(true)}>Review game</Button>
          <FriendButton player={opponent} />
        </Dialog>
      )}
    </>
  );
}

function headline(result: GameResult, me: Side): string {
  const outcome =
    result.winner === null ? "Game drawn" : result.winner === me ? "You won" : "You lost";
  return `${outcome} ${REASONS[result.reason]}`;
}

function NewGameButton({ bucket }: { bucket: string | null }) {
  const navigate = useNavigate();
  return (
    <Button variant="primary" onClick={() => void navigate("/play", { state: { start: bucket } })}>
      New game
    </Button>
  );
}

function UnratedResult() {
  const queryClient = useQueryClient();
  useEffect(() => {
    // Saved just after the result is announced
    const timer = setTimeout(() => void queryClient.invalidateQueries({ queryKey: ["games"] }), 1_500);
    return () => clearTimeout(timer);
  }, [queryClient]);
  return <p>Unrated game. Your rating stays the same.</p>;
}

/** Ratings are saved just after the result is announced, so look a few times. */
function RatingResult({ gameId, userId }: { gameId: string; userId: string }) {
  const queryClient = useQueryClient();
  const change = useQuery({
    queryKey: ["ratingChange", gameId, userId],
    queryFn: async () => {
      const user = await fetchUser(userId);
      const entry = user.ratingHistory.find((item) => item.gameId === gameId);
      if (!entry) throw new Error("Not rated yet");
      void queryClient.invalidateQueries({ queryKey: ["user"] });
      void queryClient.invalidateQueries({ queryKey: ["games"] });
      void queryClient.invalidateQueries({ queryKey: ["leaderboard"] });
      return entry;
    },
    retry: 5,
    retryDelay: 600,
    staleTime: Infinity,
  });
  if (change.isError) return <p>Your new rating isn't ready yet. It will show on your profile.</p>;
  if (!change.data) return <p>Updating your rating.</p>;
  const { before, after } = change.data;
  const delta = after.rating - before.rating;
  return (
    <p className="rating-result">
      <span className="rating-new">{after.rating}</span>
      {delta === 0 ? (
        <span>No change</span>
      ) : (
        <span className={delta > 0 ? "gain" : "loss"}>
          {delta > 0 ? "+" : "−"}
          {Math.abs(delta)} rating
        </span>
      )}
    </p>
  );
}
