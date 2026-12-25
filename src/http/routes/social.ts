import { Router, type NextFunction, type Request, type Response } from "express";
import type { FriendService } from "../../services/friendService.js";
import type { RoomService } from "../../services/roomService.js";
import { friendRequestLimiter, getRateLimiter, roomLimiter, type RateLimitConfig } from "../../lib/rateLimiter.js";
import { AppError } from "../../lib/errors.js";
import { requireAuth, type AuthenticatedRequest } from "../middleware/authMiddleware.js";
import { createRoomBodySchema, friendRequestBodySchema, roomCodeParamSchema, userIdParamSchema } from "../schemas.js";

type Handler = (userId: string, request: Request) => Promise<object | void>;

/** Runs for the signed-in user and answers with JSON. */
const handle =
  (run: Handler, status = 200) =>
  (request: AuthenticatedRequest, response: Response, next: NextFunction): void => {
    run(request.user!.userId, request).then((body) => response.status(status).send(body ?? {}), next);
  };

async function limit(userId: string, config: RateLimitConfig): Promise<void> {
  const { allowed } = await getRateLimiter().consume(`user:${userId}`, config);
  if (!allowed) throw new AppError(429, "too_many_requests", "That's a lot of requests. Wait a minute, then try again.");
}

const codeOf = (request: Request): string => roomCodeParamSchema.parse(request.params).code;
const idOf = (request: Request): string => userIdParamSchema.parse(request.params).id;

export function friendsRoutes(friends: FriendService): Router {
  const router = Router();
  router.use(requireAuth);
  router.get("/", handle((userId) => friends.list(userId)));
  router.post(
    "/requests",
    handle(async (userId, request) => {
      const target = friendRequestBodySchema.parse(request.body);
      await limit(userId, friendRequestLimiter);
      return { status: await friends.request(userId, target) };
    }),
  );
  router.post("/:id/accept", handle((userId, request) => friends.accept(userId, idOf(request))));
  router.delete("/:id", handle((userId, request) => friends.remove(userId, idOf(request))));
  return router;
}

export function roomsRoutes(rooms: RoomService): Router {
  const router = Router();
  router.use(requireAuth);
  router.post(
    "/",
    handle(async (userId, request) => {
      const { timeControl, friendId } = createRoomBodySchema.parse(request.body);
      await limit(userId, roomLimiter);
      return rooms.create(userId, timeControl, friendId);
    }, 201),
  );
  router.get("/:code", handle((userId, request) => rooms.get(codeOf(request), userId)));
  router.post(
    "/:code/join",
    handle(async (userId, request) => ({ gameId: await rooms.join(codeOf(request), userId) })),
  );
  router.post("/:code/decline", handle((userId, request) => rooms.decline(codeOf(request), userId)));
  router.delete("/:code", handle((userId, request) => rooms.cancel(codeOf(request), userId)));
  return router;
}
