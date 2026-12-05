import { Router, type Request, type Response, type NextFunction } from "express";

// Wrapper to catch async errors and pass to Express error handler
function asyncHandler(fn: (request: Request, response: Response, next: NextFunction) => void | Promise<void>) {
  return (request: Request, response: Response, next: NextFunction): void => {
    Promise.resolve(fn(request, response, next)).catch(next);
  };
}

export function leaderboardRoutes(): Router {
  const router = Router();

  // GET /leaderboard?bucket=blitz - top players for bucket (bullet | blitz | rapid)
  router.get("/", asyncHandler((_request: Request, response: Response) => {
    // TODO: Implement leaderboard
    response.status(501).send({ error: "not_implemented", message: "Leaderboard not yet implemented" });
  }));

  return router;
}