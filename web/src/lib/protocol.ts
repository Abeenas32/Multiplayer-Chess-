/**
 * Types come straight from the backend's Zod schemas (erased at build time), so
 * a change to the wire contract breaks this build instead of a live game.
 */
import type { ClientMessage, ServerMessage } from "../../../src/ws/protocol.js";

export type { ClientMessage, ServerMessage };

export type GameStateMessage = Extract<ServerMessage, { type: "game.state" }>;
export type GameResult = NonNullable<GameStateMessage["result"]>;
export type TimeControl = GameStateMessage["timeControl"];
export type Player = GameStateMessage["white"];
export type Bucket = Extract<ClientMessage, { type: "queue.join" }>["timeControl"];
export type Side = "w" | "b";
