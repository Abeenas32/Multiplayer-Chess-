/**
 * WebSocket Handler: game.draw.offer
 * Handle draw offer
 */
import type { Connection } from "../connection.js";
import type { ClientGameDrawOfferMessage } from "../protocol.js";
import { createLogger } from "../../lib/logger.js";
import { gameService } from "../../services/gameService.js";

const logger = createLogger({ level: "info" });

export async function handleGameDrawOffer(
  connection: Connection,
  message: ClientGameDrawOfferMessage,
): Promise<void> {
  const userId = connection.getUserId();

  logger.info({ userId, gameId: message.gameId }, "Draw offer received");

  try {
    const result = await gameService.handleDrawOffer(userId, message.gameId);

    if (!result) {
      // Error already handled by gameService
      return;
    }
  } catch (error) {
    logger.error({ userId, gameId: message.gameId, err: error }, "Failed to handle draw offer");
    connection.sendError("draw_offer_failed", "Failed to process draw offer");
  }
}