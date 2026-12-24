import { useSyncExternalStore } from "react";

/** A small typed value in localStorage, shared across components and tabs. */
export function createStored<T>(key: string, parse: (value: unknown) => T) {
  const read = (): T => {
    try {
      return parse(JSON.parse(localStorage.getItem(key) ?? "null"));
    } catch {
      return parse(null);
    }
  };
  let value = read();
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());
  window.addEventListener("storage", (event) => {
    if (event.key !== key && event.key !== null) return;
    value = read();
    notify();
  });
  const get = (): T => value;
  return {
    get,
    set(next: T): void {
      value = next;
      localStorage.setItem(key, JSON.stringify(next));
      notify();
    },
    use: (): T =>
      useSyncExternalStore((listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      }, get),
  };
}

export const BOARD_THEMES = ["sage", "slate", "walnut"] as const;

export interface Settings {
  boardTheme: (typeof BOARD_THEMES)[number];
  legalMoves: boolean;
  coordinates: boolean;
  animations: boolean;
  autoQueen: boolean;
}

const DEFAULTS: Settings = {
  boardTheme: "sage",
  legalMoves: true,
  coordinates: true,
  animations: true,
  autoQueen: false,
};

export const settings = createStored<Settings>("chess.settings", (value) => {
  const saved = (typeof value === "object" && value !== null ? value : {}) as Partial<Settings>;
  const merged = { ...DEFAULTS, ...saved };
  return BOARD_THEMES.includes(merged.boardTheme) ? merged : { ...merged, boardTheme: "sage" };
});

/**
 * The backend has no "which game am I in?" endpoint, so remember it here to
 * offer a way back after closing the tab.
 */
export const activeGame = createStored<{ gameId: string; userId: string } | null>(
  "chess.activeGame",
  (value) => {
    const saved = value as { gameId?: unknown; userId?: unknown } | null;
    return typeof saved?.gameId === "string" && typeof saved.userId === "string"
      ? { gameId: saved.gameId, userId: saved.userId }
      : null;
  },
);

export function clearActiveGame(gameId: string): void {
  if (activeGame.get()?.gameId === gameId) activeGame.set(null);
}
