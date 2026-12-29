/**
 * WebSocket Handler: queue.join
 * Handle matchmaking queue join request
 */
import type { Connection } from "../connection.js";
import type { ClientQueueJoinMessage } from "../protocol.js";
import { AppError } from "../../lib/errors.js";
import { createLogger } from "../../lib/logger.js";
import { getRoomService } from "../../services/roomService.js";
import { matchmakingService } from "../../services/matchmakingService.js";

const logger = createLogger();

export async function handleQueueJoin(
  connection: Connection,
  message: ClientQueueJoinMessage,
): Promise<void> {
  const userId = connection.getUserId();
  const username = connection.getUsername();

  logger.info({ userId, timeControl: message.timeControl }, "User joining matchmaking queue");

  try {
    await getRoomService().closeRoomOf(userId);
    await matchmakingService.joinQueue(userId, username, message.timeControl);
  } catch (error) {
    if (error instanceof AppError) {
      connection.sendError(error.code, error.message);
      return;
    }
    logger.error({ userId, err: error }, "Failed to join queue");
    connection.sendError("queue_join_failed", "Failed to join matchmaking queue");
  }
}