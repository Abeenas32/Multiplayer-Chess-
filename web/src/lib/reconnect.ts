/**
 * How long to wait before reconnect attempt number `attempt` (1, 2, 3, ...).
 *
 * The server gives a disconnected player 30 seconds before they lose the game.
 */
export function reconnectDelay(_attempt: number): number {
  // TODO(human): choose the backoff. Until then, retry every second.
  return 1_000;
}
