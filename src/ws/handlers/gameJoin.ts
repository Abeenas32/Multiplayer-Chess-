/**
 * WebSocket Handler: game.join
 * Handle game join/reconnect request
 */
import type { Connection } from "../connection.js";
import type { ClientGameJoinMessage } from "../protocol.js";
import { createLogger } from "../../lib/logger.js";
import { gameService } from "../../services/gameService.js";

const logger = createLogger({ level: "info" });

export async function handleGameJoin(
  connection: Connection,
  message: ClientGameJoinMessage,
): Promise<void> {
  const userId = connection.getUserId();

  logger.info({ userId, gameId: message.gameId }, "User joining game");

  try {
    await gameService.handleGameJoin(userId, message.gameId, connection);
  } catch (error) {
    logger.error({ userId, gameId: message.gameId, err: error }, "Failed to join game");
    connection.sendError("game_join_failed", "Failed to join game");
  }
}