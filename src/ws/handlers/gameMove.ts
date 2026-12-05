/**
 * WebSocket Handler: game.move
 * Handle move command
 */
import type { Connection } from "../connection.js";
import type { ClientGameMoveMessage } from "../protocol.js";
import { createLogger } from "../../lib/logger.js";
import { gameService } from "../../services/gameService.js";

const logger = createLogger({ level: "info" });

export async function handleGameMove(
  connection: Connection,
  message: ClientGameMoveMessage,
): Promise<void> {
  const userId = connection.getUserId();

  logger.debug({ userId, gameId: message.gameId, move: message.move, ply: message.ply }, "Move received");

  try {
    const result = await gameService.handleMove(userId, message.gameId, message.move, message.ply);

    if (!result) {
      // Error already sent by gameService or move was rejected
      return;
    }

    // Success - move was applied and broadcast
    // No additional response needed as broadcast handles it
  } catch (error) {
    logger.error({ userId, gameId: message.gameId, err: error }, "Failed to handle move");
    connection.sendError("move_failed", "Failed to process move");
  }
}