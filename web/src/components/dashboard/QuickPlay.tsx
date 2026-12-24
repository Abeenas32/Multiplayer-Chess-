import { BUCKETS, TIME_CONTROLS } from "../../lib/format";
import type { Bucket } from "../../lib/protocol";

export function QuickPlay({ onPlay, disabled }: { onPlay: (bucket: Bucket) => void; disabled?: boolean }) {
  return (
    <div className="quick-play">
      {BUCKETS.map((bucket) => {
        const { name, clock, blurb } = TIME_CONTROLS[bucket];
        return (
          <button key={bucket} type="button" disabled={disabled} onClick={() => onPlay(bucket)}>
            <span className="quick-clock">{clock}</span>
            <span className="quick-name">{name}</span>
            <span className="muted">{blurb}</span>
          </button>
        );
      })}
    </div>
  );
}
