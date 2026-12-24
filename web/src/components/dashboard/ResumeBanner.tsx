import { activeGame } from "../../lib/storage";
import { ButtonLink } from "../ui/Button";

export function ResumeBanner({ userId }: { userId: string }) {
  const game = activeGame.use();
  if (game?.userId !== userId) return null;
  return (
    <div className="notice notice-accent" role="status">
      <span>You have a game in progress. Your clock may be running.</span>
      <ButtonLink variant="primary" to={`/game/${game.gameId}`} state={{ live: true }}>
        Return to game
      </ButtonLink>
    </div>
  );
}
