import { useSyncExternalStore } from "react";
import { API_URL, parseError } from "./http";

/**
 * Session tokens. The backend returns both tokens in the response body and sets
 * no cookies, so they live in localStorage to survive a refresh mid-game.
 */
export interface Session {
  accessToken: string;
  refreshToken: string;
}

const KEY = "chess.session";
const EXPIRY_MARGIN_MS = 30_000;

let raw = localStorage.getItem(KEY);
let session = parse(raw);
const listeners = new Set<() => void>();

function parse(value: string | null): Session | null {
  if (!value) return null;
  try {
    const data = JSON.parse(value) as Partial<Session>;
    return data.accessToken && data.refreshToken
      ? { accessToken: data.accessToken, refreshToken: data.refreshToken }
      : null;
  } catch {
    return null;
  }
}

function sync(): void {
  const next = localStorage.getItem(KEY);
  if (next === raw) return;
  raw = next;
  session = parse(next);
  listeners.forEach((listener) => listener());
}

export function setSession(next: Session | null): void {
  if (next) localStorage.setItem(KEY, JSON.stringify(next));
  else localStorage.removeItem(KEY);
  sync();
}

export const getSession = (): Session | null => session;

window.addEventListener("storage", (event) => {
  if (event.key === KEY || event.key === null) sync();
});

function claims(token: string): { sub?: string; exp?: number } {
  try {
    const body = (token.split(".")[1] ?? "").replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(body)) as { sub?: string; exp?: number };
  } catch {
    return {};
  }
}

const isFresh = (token: string): boolean =>
  (claims(token).exp ?? 0) * 1000 > Date.now() + EXPIRY_MARGIN_MS;

export function getUserId(): string | null {
  return session ? (claims(session.accessToken).sub ?? null) : null;
}

async function withLock<T>(run: () => Promise<T>): Promise<T> {
  // Web Locks only exist on https and localhost.
  if (!("locks" in navigator)) return run();
  return await navigator.locks.request("chess.refresh", run);
}

/**
 * A usable access token, refreshed if needed. Refresh tokens are single use, so
 * tabs take turns: whoever waited picks up the pair the first tab stored.
 */
export async function getAccessToken(force = false): Promise<string | null> {
  const before = session?.accessToken;
  if (!session || !before) return null;
  if (!force && isFresh(before)) return before;

  return withLock(async () => {
    sync();
    if (!session) return null;
    if (session.accessToken !== before && isFresh(session.accessToken)) return session.accessToken;

    const response = await fetch(`${API_URL}/auth/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refreshToken: session.refreshToken }),
    });
    if (response.status === 401) {
      setSession(null);
      return null;
    }
    // Rate limits and outages are temporary: keep the session and report it.
    if (!response.ok) throw await parseError(response);
    const next = (await response.json()) as Session;
    setSession(next);
    return next.accessToken;
  });
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The signed-in user's id, or null. */
export function useUserId(): string | null {
  return useSyncExternalStore(subscribe, getUserId);
}
