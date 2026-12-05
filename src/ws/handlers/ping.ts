/**
 * WebSocket Handler: ping
 * Handle ping - respond with pong
 */
import type { Connection } from "../connection.js";
import type { ClientPingMessage } from "../protocol.js";
import { createLogger } from "../../lib/logger.js";

const logger = createLogger({ level: "info" });

export function handlePing(
  connection: Connection,
  message: ClientPingMessage,
): void {
  // Connection class handles pong response automatically
  logger.trace({ userId: connection.getUserId() }, "Ping received");
  connection.sendPong(message.ts);
}