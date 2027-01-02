import { Router, type Request, type Response, type NextFunction } from "express";
import { getUserById } from "../../db/repos/userRepo.js";
import { listGamesByUser } from "../../db/repos/gameRepo.js";
import { getRatings, getRatingHistory } from "../../db/repos/ratingRepo.js";
import { userIdParamSchema, userGamesQuerySchema } from "../schemas.js";

// Wrapper to catch async errors and pass to Express error handler
function asyncHandler(fn: (request: Request, response: Response, next: NextFunction) => void | Promise<void>) {
  return (request: Request, response: Response, next: NextFunction): void => {
    Promise.resolve(fn(request, response, next)).catch(next);
  };
}

// Validation middleware factory
function validateParams(schema: ReturnType<typeof import("zod").strictObject>) {
  return (request: Request, response: Response, next: NextFunction): void => {
    const result = schema.safeParse(request.params);
    if (!result.success) {
      response.status(400).send({ error: "validation_error", message: "Invalid parameters", details: result.error.flatten() });
      return;
    }
    next();
  };
}

function validateQuery(schema: ReturnType<typeof import("zod").strictObject>) {
  return (request: Request, response: Response, next: NextFunction): void => {
    const result = schema.safeParse(request.query);
    if (!result.success) {
      response.status(400).send({ error: "validation_error", message: "Invalid query parameters", details: result.error.flatten() });
      return;
    }
    request.query = result.data as Request["query"];
    next();
  };
}

export function usersRoutes(): Router {
  const router = Router();

  // GET /users/:id - profile and ratings
  router.get(
    "/:id",
    validateParams(userIdParamSchema),
    asyncHandler(async (request: Request, response: Response) => {
      const { id } = userIdParamSchema.parse(request.params);
      const [user, ratings, ratingHistory] = await Promise.all([
        getUserById(id),
        getRatings(id),
        getRatingHistory(id, { limit: 10 }),
      ]);

      if (!user) {
        response.status(404).send({ error: "not_found", message: "User not found" });
        return;
      }

      const ratingIn = (bucket: string) => ratings.find((rating) => rating.timeControlBucket === bucket) ?? null;
      response.send({
        id: user.id,
        username: user.username,
        createdAt: user.createdAt,
        ratings: {
          bullet: ratingIn("bullet"),
          blitz: ratingIn("blitz"),
          rapid: ratingIn("rapid"),
        },
        ratingHistory,
      });
    }),
  );

  // GET /users/:id/games?cursor= - keyset-paginated finished games
  router.get(
    "/:id/games",
    validateParams(userIdParamSchema),
    validateQuery(userGamesQuerySchema),
    asyncHandler(async (request: Request, response: Response) => {
      const { id } = userIdParamSchema.parse(request.params);
      const { cursor, limit } = userGamesQuerySchema.parse(request.query);

      const user = await getUserById(id);
      if (!user) {
        response.status(404).send({ error: "not_found", message: "User not found" });
        return;
      }

      const games = await listGamesByUser(id, { cursor, limit });

      // Determine next cursor
      const lastGame = games[games.length - 1];
      const nextCursor = games.length === limit && lastGame?.endedAt ? lastGame.endedAt.toISOString() : undefined;

      response.send({
        games,
        nextCursor,
      });
    }),
  );

  return router;
}