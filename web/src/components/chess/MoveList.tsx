import { useEffect, useRef } from "react";
import type { PlayedMove } from "../../game/position";

/** `current` is how many moves are on the board: 0 is the start position. */
export function MoveList({
  line,
  current,
  onSelect,
}: {
  line: readonly PlayedMove[];
  current: number;
  onSelect: (count: number) => void;
}) {
  const listRef = useRef<HTMLOListElement>(null);

  useEffect(() => {
    const list = listRef.current;
    const item = list?.querySelector<HTMLElement>("[aria-current]");
    if (!list || !item) return;
    // Scroll only the list; scrollIntoView would move the whole page too.
    const box = list.getBoundingClientRect();
    const target = item.getBoundingClientRect();
    list.scrollTop += target.top - box.top - box.height / 2;
    list.scrollLeft += target.left - box.left - box.width / 2;
  }, [current]);

  if (line.length === 0) return <p className="moves-empty">Moves appear here as they're played.</p>;

  const button = (index: number) => {
    const move = line[index];
    if (!move) return null;
    return (
      <button
        type="button"
        className="move"
        aria-current={current === index + 1 ? "step" : undefined}
        onClick={() => onSelect(index + 1)}
      >
        {move.san}
      </button>
    );
  };

  return (
    <ol className="moves" ref={listRef} aria-label="Moves">
      {Array.from({ length: Math.ceil(line.length / 2) }, (_, turn) => (
        <li key={turn}>
          <span className="move-number">{turn + 1}.</span>
          {button(turn * 2)}
          {button(turn * 2 + 1)}
        </li>
      ))}
    </ol>
  );
}
