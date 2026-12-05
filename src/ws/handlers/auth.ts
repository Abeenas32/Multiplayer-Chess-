/**
 * WebSocket Handler: auth
 *
 * Note: Authentication is primarily handled during HTTP upgrade in gateway.ts.
 * This handler just acknowledges the auth message if sent after connection.
 */
import type { Connection } from "../connection.js";
import type { ClientAuthMessage } from "../protocol.js";
import { createLogger } from "../../lib/logger.js";

const logger = createLogger({ level: "info" });

export function handleAuth(connection: Connection, _message: ClientAuthMessage): void {
  // Connection class already handles auth acknowledgment
  // This is a no-op if called separately
  logger.debug({ userId: connection.getUserId() }, "Auth message received (already authenticated)");
}