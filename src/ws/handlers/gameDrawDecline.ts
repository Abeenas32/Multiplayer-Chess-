/**
 * WebSocket Handler: game.draw.decline
 * Handle draw decline
 */
import type { Connection } from "../connection.js";
import type { ClientGameDrawDeclineMessage } from "../protocol.js";
import { createLogger } from "../../lib/logger.js";
import { gameService } from "../../services/gameService.js";

const logger = createLogger();

export async function handleGameDrawDecline(
  connection: Connection,
  message: ClientGameDrawDeclineMessage,
): Promise<void> {
  const userId = connection.getUserId();

  logger.debug({ userId, gameId: message.gameId }, "Draw decline received");

  try {
    const result = await gameService.handleDrawDecline(userId, message.gameId);
    if (!result.ok) {
      // Rejected by the rules (illegal move, stale ply, wrong turn, ...):
      // tell the sender so the client can roll back optimistic UI.
      connection.sendError(result.code, result.message);
    }
  } catch (error) {
    logger.error({ userId, gameId: message.gameId, err: error }, "Failed to handle draw decline");
    connection.sendError("draw_decline_failed", "Failed to process draw decline");
  }
}