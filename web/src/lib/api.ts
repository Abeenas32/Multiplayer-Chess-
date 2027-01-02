import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { ApiError, fetchApi, parseError } from "./http";
import type { Bucket, GameResult, TimeControl } from "./protocol";
import { getAccessToken, getSession, setSession, type Session } from "./session";

export interface Rating {
  rating: number;
  deviation: number;
  gamesPlayed: number;
}

export interface RatingChange {
  gameId: string;
  before: { rating: number };
  after: { rating: number };
  createdAt: string;
}

export interface UserProfile {
  id: string;
  username: string;
  createdAt: string;
  ratings: Record<Bucket, Rating | null>;
  ratingHistory: RatingChange[];
}

export interface FinishedGame {
  id: string;
  whiteId: string;
  blackId: string;
  timeControl: TimeControl;
  rated: boolean;
  result: GameResult["result"] | null;
  resultReason: GameResult["reason"] | null;
  pgn: string | null;
  finalFen: string | null;
  startedAt: string;
  endedAt: string | null;
  moves: { ply: number; san: string; uci: string }[];
}

/** A game in a list. Backends from before `moveCount` send the moves instead. */
export type GameSummary = Omit<FinishedGame, "moves"> & { moveCount?: number } & Partial<Pick<FinishedGame, "moves">>;

export interface GamePage {
  games: GameSummary[];
  nextCursor?: string;
}

export interface LeaderboardEntry extends Rating {
  userId: string;
  username: string;
}

export async function request<T>(path: string, init: RequestInit = {}, auth = true): Promise<T> {
  const send = async (force: boolean): Promise<Response> => {
    const headers = new Headers(init.headers);
    if (init.body) headers.set("Content-Type", "application/json");
    const token = auth ? await getAccessToken(force) : null;
    if (token) headers.set("Authorization", `Bearer ${token}`);
    return fetchApi(path, { ...init, headers });
  };
  let response = await send(false);
  if (response.status === 401 && auth && getSession()) response = await send(true);
  if (!response.ok) throw await parseError(response);
  return (await response.json()) as T;
}

export const post = <T>(path: string, body: object, auth = false): Promise<T> =>
  request<T>(path, { method: "POST", body: JSON.stringify(body) }, auth);

export const register = async (username: string, password: string): Promise<void> =>
  setSession(await post<Session>("/auth/register", { username, password }));

export const login = async (username: string, password: string): Promise<void> =>
  setSession(await post<Session>("/auth/login", { username, password }));

export const playAsGuest = async (): Promise<void> =>
  setSession(await post<Session>("/auth/guest", {}));

export async function logout(): Promise<void> {
  const refreshToken = getSession()?.refreshToken;
  try {
    if (refreshToken) await post("/auth/logout", { refreshToken }, true);
  } catch {
    // Signing out locally must work even when the server is unreachable.
  } finally {
    setSession(null);
  }
}

export const fetchUser = (id: string): Promise<UserProfile> => request(`/users/${id}`);

export const fetchGame = (id: string): Promise<FinishedGame> => request(`/games/${id}`);

/** Retrying a 4xx only burns the rate limit, and a timeout already took a minute; retry outages twice. */
export const shouldRetry = (count: number, error: Error): boolean =>
  error.name !== "TimeoutError" &&
  !(error instanceof ApiError && error.status < 500) && count < 2;

export const useUser = (id: string | null) =>
  useQuery({ queryKey: ["user", id], queryFn: () => fetchUser(id!), enabled: id !== null });

export const useGames = (id: string | null, limit = 20) =>
  useInfiniteQuery({
    queryKey: ["games", id, limit],
    enabled: id !== null,
    initialPageParam: "",
    queryFn: ({ pageParam }) => {
      const cursor = pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : "";
      return request<GamePage>(`/users/${id}/games?limit=${limit}${cursor}`);
    },
    getNextPageParam: (page) => page.nextCursor,
  });

export const useFinishedGame = (id: string, enabled = true) =>
  useQuery({
    queryKey: ["game", id],
    queryFn: () => fetchGame(id),
    enabled,
    staleTime: Infinity,
  });

export const useLeaderboard = (bucket: Bucket) =>
  useQuery({
    queryKey: ["leaderboard", bucket],
    queryFn: () =>
      request<{ leaderboard: LeaderboardEntry[] }>(`/leaderboard?bucket=${bucket}`).then(
        (body) => body.leaderboard,
      ),
  });
