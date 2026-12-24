import type { UserProfile } from "../../lib/api";
import { BUCKETS, TIME_CONTROLS } from "../../lib/format";

export function Ratings({ ratings }: { ratings: UserProfile["ratings"] }) {
  return (
    <dl className="ratings">
      {BUCKETS.map((bucket) => {
        const rating = ratings[bucket];
        return (
          <div key={bucket}>
            <dt>{TIME_CONTROLS[bucket].name}</dt>
            <dd className={rating ? "" : "muted"}>{rating?.rating ?? "Unrated"}</dd>
            <dd className="muted">
              {rating ? `${rating.gamesPlayed} ${rating.gamesPlayed === 1 ? "game" : "games"}` : "No games yet"}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}
