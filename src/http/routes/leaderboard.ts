import { Router, type Request, type Response, type NextFunction } from "express";
import { getLeaderboard } from "../../db/repos/ratingRepo.js";
import { leaderboardQuerySchema } from "../schemas.js";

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

export function leaderboardRoutes(): Router {
  const router = Router();

  // GET /leaderboard?bucket=blitz - top players for bucket (bullet | blitz | rapid)
  router.get(
    "/",
    validateQuery(leaderboardQuerySchema),
    asyncHandler(async (request: Request, response: Response) => {
      const { bucket } = leaderboardQuerySchema.parse(request.query);
      const leaderboard = await getLeaderboard(bucket, 50);
      response.send({ bucket, leaderboard });
    }),
  );

  return router;
}