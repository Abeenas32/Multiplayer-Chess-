/**
 * WebSocket Handler: game.draw.decline
 * Handle draw decline
 */
import type { Connection } from "../connection.js";
import type { ClientGameDrawDeclineMessage } from "../protocol.js";
import { createLogger } from "../../lib/logger.js";
import { gameService } from "../../services/gameService.js";

const logger = createLogger({ level: "info" });

export async function handleGameDrawDecline(
  connection: Connection,
  message: ClientGameDrawDeclineMessage,
): Promise<void> {
  const userId = connection.getUserId();

  logger.info({ userId, gameId: message.gameId }, "Draw decline received");

  try {
    const result = await gameService.handleDrawDecline(userId, message.gameId);

    if (!result) {
      // Error already handled by gameService
      return;
    }
  } catch (error) {
    logger.error({ userId, gameId: message.gameId, err: error }, "Failed to handle draw decline");
    connection.sendError("draw_decline_failed", "Failed to process draw decline");
  }
}