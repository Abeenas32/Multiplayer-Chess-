/**
 * WebSocket Handler: game.resign
 * Handle resignation
 */
import type { Connection } from "../connection.js";
import type { ClientGameResignMessage } from "../protocol.js";
import { createLogger } from "../../lib/logger.js";
import { gameService } from "../../services/gameService.js";

const logger = createLogger({ level: "info" });

export async function handleGameResign(
  connection: Connection,
  message: ClientGameResignMessage,
): Promise<void> {
  const userId = connection.getUserId();

  logger.info({ userId, gameId: message.gameId }, "Resignation received");

  try {
    const result = await gameService.handleResign(userId, message.gameId);

    if (!result) {
      // Error already handled by gameService
      return;
    }
  } catch (error) {
    logger.error({ userId, gameId: message.gameId, err: error }, "Failed to handle resignation");
    connection.sendError("resign_failed", "Failed to process resignation");
  }
}