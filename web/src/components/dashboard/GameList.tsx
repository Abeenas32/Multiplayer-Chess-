import { useGames } from "../../lib/api";
import { Button, ButtonLink } from "../ui/Button";
import { EmptyState, ErrorState, Skeleton } from "../ui/States";
import { GameRow } from "./GameRow";

export function GameList({ userId, own }: { userId: string; own: boolean }) {
  const history = useGames(userId);
  if (history.isPending) return <Skeleton rows={6} label="Loading games" />;
  if (history.isError && !history.data) {
    return <ErrorState error={history.error} onRetry={() => void history.refetch()} />;
  }
  const games = history.data.pages.flatMap((page) => page.games);
  if (games.length === 0) {
    return (
      <EmptyState title="No games yet">
        {own && (
          <ButtonLink variant="primary" to="/play">
            Play your first game
          </ButtonLink>
        )}
      </EmptyState>
    );
  }
  return (
    <>
      <ul className="game-list">
        {games.map((game) => (
          <GameRow key={game.id} game={game} userId={userId} />
        ))}
      </ul>
      {history.hasNextPage && (
        <Button busy={history.isFetchingNextPage} onClick={() => void history.fetchNextPage()}>
          Show older games
        </Button>
      )}
    </>
  );
}
