import { useEffect, useState } from "react";
import { remainingMs, type ClockSync } from "../../game/gameReducer";
import { formatClock } from "../../lib/format";
import type { Side } from "../../lib/protocol";

const LOW_TIME_MS = 20_000;

/**
 * Time left is always derived from the last server value and the monotonic
 * clock. Frames only decide when to repaint, so a throttled tab can't drift.
 */
export function ChessClock({ clocks, side, running }: { clocks: ClockSync; side: Side; running: boolean }) {
  const [now, setNow] = useState(clocks.at);

  useEffect(() => {
    if (!running) return;
    let frame = 0;
    let shown = "";
    const tick = (): void => {
      const time = performance.now();
      const label = formatClock(remainingMs(clocks, side, true, time));
      if (label !== shown) {
        shown = label;
        setNow(time);
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [clocks, side, running]);

  const left = remainingMs(clocks, side, running, Math.max(now, clocks.at));
  return (
    <span
      className={`clock ${running ? "running" : ""} ${left < LOW_TIME_MS ? "low" : ""}`}
      role="timer"
      aria-label={`${side === "w" ? "White" : "Black"} clock`}
    >
      {formatClock(left)}
    </span>
  );
}
