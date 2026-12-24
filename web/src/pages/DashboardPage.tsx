import { Link, useNavigate } from "react-router";
import { GameRow } from "../components/dashboard/GameRow";
import { QuickPlay } from "../components/dashboard/QuickPlay";
import { Ratings } from "../components/dashboard/Ratings";
import { RecordBar } from "../components/dashboard/RecordBar";
import { ResumeBanner } from "../components/dashboard/ResumeBanner";
import { EmptyState, ErrorState, Skeleton } from "../components/ui/States";
import { useGames, useUser } from "../lib/api";
import { useUserId } from "../lib/session";

const RECENT = 5;

export default function DashboardPage() {
  const userId = useUserId()!;
  const user = useUser(userId);
  const history = useGames(userId);
  const navigate = useNavigate();
  const games = history.data?.pages[0]?.games ?? [];

  return (
    <div className="page">
      <h1>{user.data ? `Ready to play, ${user.data.username}?` : "Ready to play?"}</h1>
      <ResumeBanner userId={userId} />
      <section aria-label="Quick play">
        <QuickPlay onPlay={(start) => void navigate("/play", { state: { start } })} />
      </section>
      <div className="dashboard-grid">
        <section aria-labelledby="recent">
          <div className="section-head">
            <h2 id="recent">Recent games</h2>
            {games.length > 0 && <Link to="/history">All games</Link>}
          </div>
          {history.isPending ? (
            <Skeleton rows={RECENT} label="Loading your games" />
          ) : history.isError ? (
            <ErrorState error={history.error} onRetry={() => void history.refetch()} />
          ) : games.length === 0 ? (
            <EmptyState title="No games yet">
              <p className="muted">Pick a time control above. Finished games show up here to replay.</p>
            </EmptyState>
          ) : (
            <ul className="game-list">
              {games.slice(0, RECENT).map((game) => (
                <GameRow key={game.id} game={game} userId={userId} />
              ))}
            </ul>
          )}
        </section>
        <section aria-labelledby="ratings">
          <div className="section-head">
            <h2 id="ratings">Your ratings</h2>
            <Link to={`/profile/${userId}`}>Profile</Link>
          </div>
          {user.isPending ? (
            <Skeleton label="Loading your ratings" />
          ) : user.isError ? (
            <ErrorState error={user.error} onRetry={() => void user.refetch()} />
          ) : (
            <Ratings ratings={user.data.ratings} />
          )}
          {games.length > 0 && <RecordBar games={games} userId={userId} />}
        </section>
      </div>
    </div>
  );
}
