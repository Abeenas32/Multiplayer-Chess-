import { useState } from "react";
import { Link } from "react-router";
import { EmptyState, ErrorState, Skeleton } from "../components/ui/States";
import { Segmented } from "../components/ui/Segmented";
import { useLeaderboard } from "../lib/api";
import { BUCKETS, TIME_CONTROLS } from "../lib/format";
import type { Bucket } from "../lib/protocol";
import { useUserId } from "../lib/session";

export default function LeaderboardPage() {
  const [bucket, setBucket] = useState<Bucket>("blitz");
  const board = useLeaderboard(bucket);
  const me = useUserId();

  return (
    <div className="page">
      <h1>Leaderboard</h1>
      <Segmented
        legend="Time control"
        name="bucket"
        value={bucket}
        onChange={setBucket}
        options={BUCKETS.map((value) => ({ value, label: TIME_CONTROLS[value].name }))}
      />
      {board.isPending ? (
        <Skeleton rows={8} label="Loading leaderboard" />
      ) : board.isError ? (
        <ErrorState error={board.error} onRetry={() => void board.refetch()} />
      ) : board.data.length === 0 ? (
        <EmptyState title={`Nobody has a ${TIME_CONTROLS[bucket].name.toLowerCase()} rating yet`}>
          <p className="muted">Finish one game to take first place.</p>
        </EmptyState>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th scope="col">Rank</th>
              <th scope="col">Player</th>
              <th scope="col">Rating</th>
              <th scope="col">Games</th>
            </tr>
          </thead>
          <tbody>
            {board.data.map((entry, index) => (
              <tr key={entry.userId} className={entry.userId === me ? "me" : undefined}>
                <td>{index + 1}</td>
                <td>
                  <Link to={`/profile/${entry.userId}`}>{entry.username}</Link>
                </td>
                <td>{entry.rating}</td>
                <td>{entry.gamesPlayed}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
