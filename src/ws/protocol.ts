/**
 * WebSocket Protocol - Zod schemas for all client↔server messages.
 * Matches PROTOCOL.md exactly.
 */
import { z } from "zod";

/* ============================================================
 * Client → Server Messages
 * ============================================================ */

export const ClientAuthMessage = z.strictObject({
  type: z.literal("auth"),
  token: z.string().min(1),
});

export const ClientQueueJoinMessage = z.strictObject({
  type: z.literal("queue.join"),
  timeControl: z.enum(["bullet", "blitz", "rapid"]),
});

export const ClientQueueLeaveMessage = z.strictObject({
  type: z.literal("queue.leave"),
});

export const ClientGameJoinMessage = z.strictObject({
  type: z.literal("game.join"),
  gameId: z.string().uuid("Invalid game ID format"),
});

export const ClientGameMoveMessage = z.strictObject({
  type: z.literal("game.move"),
  gameId: z.string().uuid("Invalid game ID format"),
  move: z.string().min(1),
  ply: z.number().int().nonnegative(),
});

export const ClientGameResignMessage = z.strictObject({
  type: z.literal("game.resign"),
  gameId: z.string().uuid("Invalid game ID format"),
});

export const ClientGameDrawOfferMessage = z.strictObject({
  type: z.literal("game.draw.offer"),
  gameId: z.string().uuid("Invalid game ID format"),
});

export const ClientGameDrawAcceptMessage = z.strictObject({
  type: z.literal("game.draw.accept"),
  gameId: z.string().uuid("Invalid game ID format"),
});

export const ClientGameDrawDeclineMessage = z.strictObject({
  type: z.literal("game.draw.decline"),
  gameId: z.string().uuid("Invalid game ID format"),
});

export const ClientPingMessage = z.strictObject({
  type: z.literal("ping"),
  ts: z.number().int().optional(),
});

/** Discriminated union of all client→server messages */
export const ClientMessage = z.discriminatedUnion("type", [
  ClientAuthMessage,
  ClientQueueJoinMessage,
  ClientQueueLeaveMessage,
  ClientGameJoinMessage,
  ClientGameMoveMessage,
  ClientGameResignMessage,
  ClientGameDrawOfferMessage,
  ClientGameDrawAcceptMessage,
  ClientGameDrawDeclineMessage,
  ClientPingMessage,
]);

/* ============================================================
 * Server → Client Messages
 * ============================================================ */

export const ServerAuthOkMessage = z.strictObject({
  type: z.literal("auth.ok"),
  userId: z.string(),
  username: z.string(),
});

export const ServerQueueMatchedMessage = z.strictObject({
  type: z.literal("queue.matched"),
  gameId: z.string().uuid(),
  color: z.enum(["w", "b"]),
  opponent: z.strictObject({
    id: z.string(),
    username: z.string(),
    rating: z.number().int(),
  }),
  timeControl: z.strictObject({
    initialMs: z.number().int().positive(),
    incrementMs: z.number().int().nonnegative(),
  }),
});

export const ServerGameStateMessage = z.strictObject({
  type: z.literal("game.state"),
  gameId: z.string().uuid(),
  white: z.strictObject({
    id: z.string(),
    username: z.string(),
  }),
  black: z.strictObject({
    id: z.string(),
    username: z.string(),
  }),
  timeControl: z.strictObject({
    initialMs: z.number().int().positive(),
    incrementMs: z.number().int().nonnegative(),
  }),
  rated: z.boolean(),
  fen: z.string(),
  ply: z.number().int().nonnegative(),
  turn: z.enum(["w", "b"]),
  status: z.enum(["active", "finished"]),
  result: z
    .strictObject({
      result: z.enum(["1-0", "0-1", "1/2-1/2"]),
      reason: z.enum([
        "checkmate",
        "resignation",
        "timeout",
        "abandonment",
        "agreement",
        "stalemate",
        "insufficient_material",
        "threefold_repetition",
        "fifty_move",
      ]),
      winner: z.enum(["w", "b"]).nullable(),
    })
    .nullable(),
  moves: z.array(
    z.strictObject({
      ply: z.number().int().nonnegative(),
      san: z.string(),
      uci: z.string(),
    }),
  ),
  drawOffer: z.enum(["w", "b"]).nullable(),
  legalMoves: z.array(z.string()),
  clocks: z.strictObject({
    whiteMs: z.number().int().nonnegative(),
    blackMs: z.number().int().nonnegative(),
  }),
  startedAt: z.string().datetime({ offset: true }),
});

export const ServerGameMoveMessage = z.strictObject({
  type: z.literal("game.move"),
  gameId: z.string().uuid(),
  ply: z.number().int().nonnegative(),
  uci: z.string(),
  san: z.string(),
  clocks: z.strictObject({
    whiteMs: z.number().int().nonnegative(),
    blackMs: z.number().int().nonnegative(),
  }),
});

export const ServerGameClockMessage = z.strictObject({
  type: z.literal("game.clock"),
  gameId: z.string().uuid(),
  whiteMs: z.number().int().nonnegative(),
  blackMs: z.number().int().nonnegative(),
});

export const ServerGameEndMessage = z.strictObject({
  type: z.literal("game.end"),
  gameId: z.string().uuid(),
  result: z.strictObject({
    result: z.enum(["1-0", "0-1", "1/2-1/2"]),
    reason: z.enum([
      "checkmate",
      "resignation",
      "timeout",
      "abandonment",
      "agreement",
      "stalemate",
      "insufficient_material",
      "threefold_repetition",
      "fifty_move",
    ]),
    winner: z.enum(["w", "b"]).nullable(),
  }),
  clocks: z.strictObject({
    whiteMs: z.number().int().nonnegative(),
    blackMs: z.number().int().nonnegative(),
  }),
});

export const ServerGameDrawOfferedMessage = z.strictObject({
  type: z.literal("game.draw.offered"),
  gameId: z.string().uuid(),
  by: z.enum(["w", "b"]),
});

export const ServerOpponentStatusMessage = z.strictObject({
  type: z.literal("opponent.status"),
  gameId: z.string().uuid(),
  status: z.enum(["connected", "disconnected"]),
});

/** Your friends, requests or their online status changed: fetch the list again */
export const ServerFriendsChangedMessage = z.strictObject({
  type: z.literal("friends.changed"),
  notice: z.strictObject({ kind: z.enum(["request", "accepted"]), username: z.string() }).optional(),
});

export const ServerRoomInviteMessage = z.strictObject({
  type: z.literal("room.invite"),
  code: z.string(),
  from: z.strictObject({ id: z.string(), username: z.string() }),
  timeControl: z.enum(["bullet", "blitz", "rapid"]),
});

export const ServerRoomDeclinedMessage = z.strictObject({
  type: z.literal("room.declined"),
  code: z.string(),
  username: z.string(),
});

export const ServerErrorMessage = z.strictObject({
  type: z.literal("error"),
  code: z.string(),
  message: z.string(),
});

export const ServerPingMessage = z.strictObject({
  type: z.literal("ping"),
  ts: z.number().int().optional(),
});

export const ServerPongMessage = z.strictObject({
  type: z.literal("pong"),
  ts: z.number().int().optional(),
});

/** Discriminated union of all server→client messages */
export const ServerMessage = z.discriminatedUnion("type", [
  ServerAuthOkMessage,
  ServerQueueMatchedMessage,
  ServerGameStateMessage,
  ServerGameMoveMessage,
  ServerGameClockMessage,
  ServerGameEndMessage,
  ServerGameDrawOfferedMessage,
  ServerOpponentStatusMessage,
  ServerFriendsChangedMessage,
  ServerRoomInviteMessage,
  ServerRoomDeclinedMessage,
  ServerErrorMessage,
  ServerPingMessage,
  ServerPongMessage,
]);

/* ============================================================
 * Type Exports
 * ============================================================ */

export type ClientAuthMessage = z.infer<typeof ClientAuthMessage>;
export type ClientQueueJoinMessage = z.infer<typeof ClientQueueJoinMessage>;
export type ClientQueueLeaveMessage = z.infer<typeof ClientQueueLeaveMessage>;
export type ClientGameJoinMessage = z.infer<typeof ClientGameJoinMessage>;
export type ClientGameMoveMessage = z.infer<typeof ClientGameMoveMessage>;
export type ClientGameResignMessage = z.infer<typeof ClientGameResignMessage>;
export type ClientGameDrawOfferMessage = z.infer<typeof ClientGameDrawOfferMessage>;
export type ClientGameDrawAcceptMessage = z.infer<typeof ClientGameDrawAcceptMessage>;
export type ClientGameDrawDeclineMessage = z.infer<typeof ClientGameDrawDeclineMessage>;
export type ClientPingMessage = z.infer<typeof ClientPingMessage>;
export type ClientMessage = z.infer<typeof ClientMessage>;

export type ServerAuthOkMessage = z.infer<typeof ServerAuthOkMessage>;
export type ServerQueueMatchedMessage = z.infer<typeof ServerQueueMatchedMessage>;
export type ServerGameStateMessage = z.infer<typeof ServerGameStateMessage>;
export type ServerGameMoveMessage = z.infer<typeof ServerGameMoveMessage>;
export type ServerGameClockMessage = z.infer<typeof ServerGameClockMessage>;
export type ServerGameEndMessage = z.infer<typeof ServerGameEndMessage>;
export type ServerGameDrawOfferedMessage = z.infer<typeof ServerGameDrawOfferedMessage>;
export type ServerOpponentStatusMessage = z.infer<typeof ServerOpponentStatusMessage>;
export type ServerFriendsChangedMessage = z.infer<typeof ServerFriendsChangedMessage>;
export type ServerRoomInviteMessage = z.infer<typeof ServerRoomInviteMessage>;
export type ServerRoomDeclinedMessage = z.infer<typeof ServerRoomDeclinedMessage>;
export type ServerErrorMessage = z.infer<typeof ServerErrorMessage>;
export type ServerPingMessage = z.infer<typeof ServerPingMessage>;
export type ServerPongMessage = z.infer<typeof ServerPongMessage>;
export type ServerMessage = z.infer<typeof ServerMessage>;

/* ============================================================
 * Helpers
 * ============================================================ */

/** Parse and validate a raw client message */
export function parseClientMessage(data: unknown): ClientMessage {
  return ClientMessage.parse(data);
}

/** Serialize a server message (single JSON.stringify per broadcast) */
export function serializeServerMessage(msg: ServerMessage): string {
  return JSON.stringify(msg);
}