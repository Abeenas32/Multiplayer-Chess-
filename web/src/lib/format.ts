import type { FinishedGame } from "./api";
import type { Bucket, GameResult, Side, TimeControl } from "./protocol";

/** Matches the presets in the backend's matchmakingService. */
export const TIME_CONTROLS: Record<Bucket, { name: string; clock: string; blurb: string }> = {
  bullet: { name: "Bullet", clock: "1+0", blurb: "One minute each. No time to think." },
  blitz: { name: "Blitz", clock: "3+2", blurb: "Three minutes, plus two seconds a move." },
  rapid: { name: "Rapid", clock: "10+5", blurb: "Ten minutes, plus five seconds a move." },
};

export const BUCKETS = Object.keys(TIME_CONTROLS) as Bucket[];

export const isBucket = (value: unknown): value is Bucket => BUCKETS.includes(value as Bucket);

export const clockLabel = (tc: TimeControl): string =>
  `${tc.initialMs / 60_000}+${tc.incrementMs / 1000}`;

export const bucketOf = (tc: TimeControl): Bucket | null =>
  BUCKETS.find((bucket) => TIME_CONTROLS[bucket].clock === clockLabel(tc)) ?? null;

export const timeControlName = (tc: TimeControl): string => {
  const bucket = bucketOf(tc);
  return bucket ? `${TIME_CONTROLS[bucket].name} ${clockLabel(tc)}` : clockLabel(tc);
};

export function formatClock(ms: number): string {
  const safe = Math.max(0, ms);
  if (safe < 20_000) {
    const tenths = Math.floor(safe / 100);
    return `0:${String(Math.floor(tenths / 10)).padStart(2, "0")}.${tenths % 10}`;
  }
  const seconds = Math.floor(safe / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

export const REASONS: Record<GameResult["reason"], string> = {
  checkmate: "by checkmate",
  resignation: "by resignation",
  timeout: "on time",
  abandonment: "by abandonment",
  agreement: "by agreement",
  stalemate: "by stalemate",
  insufficient_material: "by insufficient material",
  threefold_repetition: "by threefold repetition",
  fifty_move: "by the fifty-move rule",
};

export const winnerOf = (result: FinishedGame["result"]): Side | null =>
  result === "1-0" ? "w" : result === "0-1" ? "b" : null;

export type Outcome = "Won" | "Lost" | "Drew";

export function outcomeFor(result: FinishedGame["result"], side: Side): Outcome {
  const winner = winnerOf(result);
  return winner === null ? "Drew" : winner === side ? "Won" : "Lost";
}

/** Game rows only carry player ids; the names are in the PGN headers. */
export function playersOf(game: FinishedGame): { white: string; black: string } {
  const header = (name: string) =>
    new RegExp(`\\[${name} "([^"]*)"\\]`).exec(game.pgn ?? "")?.[1] ?? "Unknown player";
  return { white: header("White"), black: header("Black") };
}

export function relativeDate(iso: string): string {
  const seconds = (Date.parse(iso) - Date.now()) / 1000;
  const format = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
  if (seconds > -60) return "just now";
  if (seconds > -3600) return format.format(Math.round(seconds / 60), "minute");
  if (seconds > -86_400) return format.format(Math.round(seconds / 3600), "hour");
  if (seconds > -604_800) return format.format(Math.round(seconds / 86_400), "day");
  return new Date(iso).toLocaleDateString("en", { day: "numeric", month: "short", year: "numeric" });
}

export const isGuest = (username: string): boolean => username.startsWith("guest_");
