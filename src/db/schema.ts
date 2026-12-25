import {
  pgTable,
  text,
  timestamp,
  integer,
  jsonb,
  boolean,
  pgEnum,
  primaryKey,
  index,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

export const gameStatus = pgEnum("game_status", ["active", "finished"]);
export const gameResultCode = pgEnum("game_result_code", ["1-0", "0-1", "1/2-1/2"]);
export const gameEndReason = pgEnum("game_end_reason", [
  "checkmate",
  "resignation",
  "timeout",
  "abandonment",
  "agreement",
  "stalemate",
  "insufficient_material",
  "threefold_repetition",
  "fifty_move",
]);
export const side = pgEnum("side", ["w", "b"]);
export const timeControlBucket = pgEnum("time_control_bucket", ["bullet", "blitz", "rapid"]);

export const users = pgTable(
  "users",
  {
    id: text("id").primaryKey(),
    username: text("username").notNull().unique(),
    passwordHash: text("password_hash"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    usernameLowerIdx: index("users_username_lower_idx").on(sql`lower(${table.username})`),
  }),
);

/** One row per pair, with the ids sorted. A request until `acceptedAt` is set. */
export const friendships = pgTable(
  "friendships",
  {
    userA: text("user_a")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    userB: text("user_b")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    requestedBy: text("requested_by").notNull(),
    acceptedAt: timestamp("accepted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.userA, table.userB] }),
    userBIdx: index("friendships_user_b_idx").on(table.userB),
  }),
);

export const games = pgTable(
  "games",
  {
    id: text("id").primaryKey(),
    whiteId: text("white_id")
      .notNull()
      .references(() => users.id),
    blackId: text("black_id")
      .notNull()
      .references(() => users.id),
    timeControl: jsonb("time_control").$type<{ initialMs: number; incrementMs: number }>().notNull(),
    rated: boolean("rated").notNull().default(true),
    status: gameStatus("status").notNull().default("active"),
    result: gameResultCode("result"),
    resultReason: gameEndReason("result_reason"),
    pgn: text("pgn"),
    finalFen: text("final_fen"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
  },
  (table) => ({
    whiteEndedIdx: index("games_white_id_ended_at_idx").on(table.whiteId, table.endedAt),
    blackEndedIdx: index("games_black_id_ended_at_idx").on(table.blackId, table.endedAt),
  }),
);

export const moves = pgTable(
  "moves",
  {
    gameId: text("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    ply: integer("ply").notNull(),
    san: text("san").notNull(),
    uci: text("uci").notNull(),
    timeSpentMs: integer("time_spent_ms").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.gameId, table.ply] }),
  }),
);

export const ratings = pgTable(
  "ratings",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    timeControlBucket: timeControlBucket("time_control_bucket").notNull(),
    rating: integer("rating").notNull().default(1500),
    deviation: integer("deviation").notNull().default(350),
    volatility: integer("volatility").notNull().default(60),
    gamesPlayed: integer("games_played").notNull().default(0),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.userId, table.timeControlBucket] }),
    bucketRatingIdx: index("ratings_bucket_rating_idx").on(table.timeControlBucket, table.rating),
  }),
);

export const ratingHistory = pgTable(
  "rating_history",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    gameId: text("game_id")
      .notNull()
      .references(() => games.id, { onDelete: "cascade" }),
    before: jsonb("before")
      .$type<{ rating: number; deviation: number; volatility: number }>()
      .notNull(),
    after: jsonb("after")
      .$type<{ rating: number; deviation: number; volatility: number }>()
      .notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.gameId, table.userId] }),
    userIdx: index("rating_history_user_id_idx").on(table.userId),
  }),
);

export type User = typeof users.$inferSelect;
export type NewUser = typeof users.$inferInsert;
export type Game = typeof games.$inferSelect;
export type NewGame = typeof games.$inferInsert;
export type Move = typeof moves.$inferSelect;
export type NewMove = typeof moves.$inferInsert;
export type Rating = typeof ratings.$inferSelect;
export type NewRating = typeof ratings.$inferInsert;
export type RatingHistory = typeof ratingHistory.$inferSelect;
export type NewRatingHistory = typeof ratingHistory.$inferInsert;