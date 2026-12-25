import { z } from "zod";

// Password must be 8-128 chars, with at least one uppercase, one lowercase, one number, one special char
const passwordSchema = z.string().min(8).max(128).regex(
  /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?]).+$/,
  "Password must contain at least one uppercase letter, one lowercase letter, one number, and one special character"
);

export const registerBodySchema = z.strictObject({
  username: z.string().min(3).max(32).regex(/^[a-zA-Z0-9_]+$/),
  password: passwordSchema,
});

export const loginBodySchema = z.strictObject({
  username: z.string().min(3).max(32),
  password: z.string().min(8).max(128), // Login accepts any 8+ char password (validation done server-side)
});

export const guestBodySchema = z.strictObject({});

export const refreshBodySchema = z.strictObject({
  refreshToken: z.string().min(1),
});

export const logoutBodySchema = z.strictObject({
  refreshToken: z.string().min(1),
});

// User routes
export const userIdParamSchema = z.strictObject({
  id: z.string().uuid("Invalid user ID format"),
});

export const userGamesQuerySchema = z.strictObject({
  cursor: z.string().datetime({ offset: true }).optional().transform((v) => (v ? new Date(v) : undefined)),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

// Friends and rooms
export const friendRequestBodySchema = z.union([
  z.strictObject({ username: z.string().trim().min(1).max(32) }),
  z.strictObject({ userId: z.string().uuid() }),
]);

export const createRoomBodySchema = z.strictObject({
  timeControl: z.enum(["bullet", "blitz", "rapid"]),
  friendId: z.string().uuid().optional(),
});

export const roomCodeParamSchema = z.strictObject({
  code: z.string().toUpperCase().regex(/^[2-9A-HJKMNP-Z]{6}$/, "Invalid room code"),
});

// Game routes
export const gameIdParamSchema = z.strictObject({
  id: z.string().uuid("Invalid game ID format"),
});

// Leaderboard routes
export const leaderboardQuerySchema = z.strictObject({
  bucket: z.enum(["bullet", "blitz", "rapid"]),
});

export type RegisterBody = z.infer<typeof registerBodySchema>;
export type LoginBody = z.infer<typeof loginBodySchema>;
export type GuestBody = z.infer<typeof guestBodySchema>;
export type RefreshBody = z.infer<typeof refreshBodySchema>;
export type LogoutBody = z.infer<typeof logoutBodySchema>;
export type UserIdParam = z.infer<typeof userIdParamSchema>;
export type UserGamesQuery = z.infer<typeof userGamesQuerySchema>;
export type GameIdParam = z.infer<typeof gameIdParamSchema>;
export type LeaderboardQuery = z.infer<typeof leaderboardQuerySchema>;