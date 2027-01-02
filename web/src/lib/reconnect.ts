const MAX_MS = 8_000;

/**
 * How long to wait before reconnect attempt number `attempt` (1, 2, 3, ...).
 *
 * Doubles up to 8 seconds, because the server gives a disconnected player only
 * 30 before they lose the game. Half of it is random: when the server restarts,
 * everyone drops at the same moment and would otherwise come back together.
 */
export function reconnectDelay(attempt: number): number {
  const delay = Math.min(MAX_MS, 1_000 * 2 ** (attempt - 1));
  return delay / 2 + (delay / 2) * Math.random();
}
