/**
 * WebSocket Handler: game.draw.accept
 * Handle draw acceptance
 */
import type { Connection } from "../connection.js";
import type { ClientGameDrawAcceptMessage } from "../protocol.js";
import { createLogger } from "../../lib/logger.js";
import { gameService } from "../../services/gameService.js";

const logger = createLogger();

export async function handleGameDrawAccept(
  connection: Connection,
  message: ClientGameDrawAcceptMessage,
): Promise<void> {
  const userId = connection.getUserId();

  logger.debug({ userId, gameId: message.gameId }, "Draw acceptance received");

  try {
    const result = await gameService.handleDrawAccept(userId, message.gameId);
    if (!result.ok) {
      // Rejected by the rules (illegal move, stale ply, wrong turn, ...):
      // tell the sender so the client can roll back optimistic UI.
      connection.sendError(result.code, result.message);
    }
  } catch (error) {
    logger.error({ userId, gameId: message.gameId, err: error }, "Failed to handle draw acceptance");
    connection.sendError("draw_accept_failed", "Failed to process draw acceptance");
  }
}