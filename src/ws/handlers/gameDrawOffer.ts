/**
 * WebSocket Handler: game.draw.offer
 * Handle draw offer
 */
import type { Connection } from "../connection.js";
import type { ClientGameDrawOfferMessage } from "../protocol.js";
import { createLogger } from "../../lib/logger.js";
import { gameService } from "../../services/gameService.js";

const logger = createLogger();

export async function handleGameDrawOffer(
  connection: Connection,
  message: ClientGameDrawOfferMessage,
): Promise<void> {
  const userId = connection.getUserId();

  logger.debug({ userId, gameId: message.gameId }, "Draw offer received");

  try {
    const result = await gameService.handleDrawOffer(userId, message.gameId);
    if (!result.ok) {
      // Rejected by the rules (illegal move, stale ply, wrong turn, ...):
      // tell the sender so the client can roll back optimistic UI.
      connection.sendError(result.code, result.message);
    }
  } catch (error) {
    logger.error({ userId, gameId: message.gameId, err: error }, "Failed to handle draw offer");
    connection.sendError("draw_offer_failed", "Failed to process draw offer");
  }
}