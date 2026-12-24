import { GameList } from "../components/dashboard/GameList";
import { useUserId } from "../lib/session";

export default function HistoryPage() {
  return (
    <div className="page">
      <h1>Your games</h1>
      <GameList userId={useUserId()!} own />
    </div>
  );
}
