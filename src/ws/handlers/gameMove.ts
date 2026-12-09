/**
 * WebSocket Handler: game.move
 * Handle move command
 */
import type { Connection } from "../connection.js";
import type { ClientGameMoveMessage } from "../protocol.js";
import { createLogger } from "../../lib/logger.js";
import { gameService } from "../../services/gameService.js";

const logger = createLogger();

export async function handleGameMove(
  connection: Connection,
  message: ClientGameMoveMessage,
): Promise<void> {
  const userId = connection.getUserId();

  logger.debug({ userId, gameId: message.gameId, move: message.move, ply: message.ply }, "Move received");

  try {
    const result = await gameService.handleMove(userId, message.gameId, message.move, message.ply);
    if (!result.ok) {
      // Rejected by the rules (illegal move, stale ply, wrong turn, ...):
      // tell the sender so the client can roll back optimistic UI.
      connection.sendError(result.code, result.message);
    }
  } catch (error) {
    logger.error({ userId, gameId: message.gameId, err: error }, "Failed to handle move");
    connection.sendError("move_failed", "Failed to process move");
  }
}