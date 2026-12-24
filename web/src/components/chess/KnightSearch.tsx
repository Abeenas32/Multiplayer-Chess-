import { useEffect, useState } from "react";
import { Piece } from "./pieces";

/** A knight's walk over all but the centre square of a 3x3 board, and back. */
const TOUR = [0, 5, 6, 1, 8, 3, 2, 7];

export function KnightSearch() {
  const [step, setStep] = useState(0);
  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const timer = setInterval(() => setStep((current) => (current + 1) % TOUR.length), 700);
    return () => clearInterval(timer);
  }, []);

  const here = TOUR[step]!;
  const trail = [1, 2, 3].map((back) => TOUR[(step - back + TOUR.length) % TOUR.length]);
  return (
    <div className="knight-search" aria-hidden="true">
      {Array.from({ length: 9 }, (_, index) => (
        <span key={index} className={trail.includes(index) ? `trail-${trail.indexOf(index)}` : undefined} />
      ))}
      <div
        className="knight"
        style={{ transform: `translate(${(here % 3) * 100}%, ${Math.floor(here / 3) * 100}%)` }}
      >
        <Piece type="n" color="w" />
      </div>
    </div>
  );
}
