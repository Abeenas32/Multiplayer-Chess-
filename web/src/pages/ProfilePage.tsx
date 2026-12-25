import { Link, useParams } from "react-router";
import { GameList } from "../components/dashboard/GameList";
import { Ratings } from "../components/dashboard/Ratings";
import { FriendButton } from "../components/social/FriendButton";
import { Avatar } from "../components/ui/Avatar";
import { EmptyState, ErrorState, Skeleton } from "../components/ui/States";
import { useUser } from "../lib/api";
import { relativeDate } from "../lib/format";
import { ApiError } from "../lib/http";
import { useUserId } from "../lib/session";

export default function ProfilePage() {
  const { userId = "" } = useParams();
  const own = useUserId() === userId;
  const user = useUser(userId);

  if (user.isPending) {
    return (
      <div className="page">
        <Skeleton rows={5} label="Loading profile" />
      </div>
    );
  }
  if (user.isError) {
    const missing = user.error instanceof ApiError && [400, 404].includes(user.error.status);
    return (
      <div className="page">
        {missing ? (
          <EmptyState title="There's no player here">
            <Link to="/leaderboard">See the leaderboard</Link>
          </EmptyState>
        ) : (
          <ErrorState error={user.error} onRetry={() => void user.refetch()} />
        )}
      </div>
    );
  }

  const { username, createdAt, ratings, ratingHistory } = user.data;
  const joined = new Date(createdAt).toLocaleDateString("en", { month: "long", year: "numeric" });
  return (
    <div className="page">
      <div className="profile-head">
        <Avatar name={username} size={64} />
        <div>
          <h1>{username}</h1>
          <p className="muted">Joined {joined}</p>
        </div>
        <FriendButton player={{ id: userId, username }} />
      </div>
      <Ratings ratings={ratings} />
      <div className="dashboard-grid">
        <section aria-labelledby="games">
          <h2 id="games">Games</h2>
          <GameList userId={userId} own={own} />
        </section>
        <section aria-labelledby="changes">
          <h2 id="changes">Rating changes</h2>
          {ratingHistory.length === 0 ? (
            <p className="muted">None yet.</p>
          ) : (
            <ol className="changes">
              {ratingHistory.map(({ gameId, before, after, createdAt: at }) => {
                const delta = after.rating - before.rating;
                return (
                  <li key={gameId}>
                    <Link to={`/game/${gameId}`}>
                      <span>{after.rating}</span>
                      <span className={delta >= 0 ? "gain" : "loss"}>
                        {delta >= 0 ? "+" : "−"}
                        {Math.abs(delta)}
                      </span>
                      <time className="muted" dateTime={at}>
                        {relativeDate(at)}
                      </time>
                    </Link>
                  </li>
                );
              })}
            </ol>
          )}
        </section>
      </div>
    </div>
  );
}
