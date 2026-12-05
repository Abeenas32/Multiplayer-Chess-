/**
 * WebSocket Handler: queue.leave
 * Handle matchmaking queue leave request
 */
import type { Connection } from "../connection.js";
import type { ClientQueueLeaveMessage } from "../protocol.js";
import { createLogger } from "../../lib/logger.js";
import { matchmakingService } from "../../services/matchmakingService.js";

const logger = createLogger({ level: "info" });

export async function handleQueueLeave(
  connection: Connection,
  _message: ClientQueueLeaveMessage,
): Promise<void> {
  const userId = connection.getUserId();

  logger.info({ userId }, "User leaving matchmaking queue");

  try {
    await matchmakingService.leaveQueue(userId);
  } catch (error) {
    logger.error({ userId, err: error }, "Failed to leave queue");
    connection.sendError("queue_leave_failed", "Failed to leave matchmaking queue");
  }
}