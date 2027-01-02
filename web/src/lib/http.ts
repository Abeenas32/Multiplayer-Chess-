export const API_URL: string = (import.meta.env.VITE_API_URL ?? "/api").replace(/\/+$/, "");

/** On another host the backend serves both; on ours a proxy maps /api and /ws. */
export const WS_URL: string =
  import.meta.env.VITE_WS_URL ??
  (API_URL.startsWith("http") ? `${API_URL}/ws` : `${location.origin}/ws`).replace(/^http/, "ws");

/** Long, because a sleeping backend can take most of a minute to wake up. */
const TIMEOUT_MS = 60_000;

/** fetch from the backend, failing if it never answers. */
export const fetchApi = (path: string, init: RequestInit = {}): Promise<Response> =>
  fetch(`${API_URL}${path}`, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly fields: Record<string, string[]> = {},
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export async function parseError(response: Response): Promise<ApiError> {
  const body = (await response.json().catch(() => ({}))) as {
    error?: string;
    message?: string;
    details?: { fieldErrors?: Record<string, string[]> };
  };
  const fallback =
    response.status >= 500
      ? "The game server isn't responding. Try again in a moment."
      : "That request didn't go through.";
  return new ApiError(
    response.status,
    body.error ?? "http_error",
    body.message ?? fallback,
    body.details?.fieldErrors,
  );
}

export function errorText(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  return "Can't reach the game server. Check your connection and try again.";
}
