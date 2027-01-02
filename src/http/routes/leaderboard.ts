import { Router, type Request, type Response, type NextFunction } from "express";
import type { Redis } from "ioredis";
import { getLeaderboard } from "../../db/repos/ratingRepo.js";
import { createLogger } from "../../lib/logger.js";
import { RedisKeys } from "../../redis/keys.js";
import { leaderboardQuerySchema } from "../schemas.js";

const logger = createLogger();
const CACHE_SECONDS = 30;

// Wrapper to catch async errors and pass to Express error handler
function asyncHandler(fn: (request: Request, response: Response, next: NextFunction) => void | Promise<void>) {
  return (request: Request, response: Response, next: NextFunction): void => {
    Promise.resolve(fn(request, response, next)).catch(next);
  };
}

// Validation middleware factory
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

export function leaderboardRoutes(redis: Redis): Router {
  const router = Router();

  // GET /leaderboard?bucket=blitz - top players for bucket (bullet | blitz | rapid)
  router.get(
    "/",
    validateQuery(leaderboardQuerySchema),
    asyncHandler(async (request: Request, response: Response) => {
      const { bucket } = leaderboardQuerySchema.parse(request.query);
      const key = RedisKeys.leaderboard(bucket);
      // Only a shortcut: without Redis it comes straight from the database
      const ignore = (error: unknown): null => {
        logger.warn({ err: error }, "Leaderboard cache unavailable");
        return null;
      };
      let body = await redis.get(key).catch(ignore);
      if (body === null) {
        body = JSON.stringify({ bucket, leaderboard: await getLeaderboard(bucket, 50) });
        await redis.set(key, body, "EX", CACHE_SECONDS).catch(ignore);
      }
      response.type("json").send(body);
    }),
  );

  return router;
}