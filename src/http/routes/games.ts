import { Router, type Request, type Response, type NextFunction } from "express";

// Wrapper to catch async errors and pass to Express error handler
function asyncHandler(fn: (request: Request, response: Response, next: NextFunction) => void | Promise<void>) {
  return (request: Request, response: Response, next: NextFunction): void => {
    Promise.resolve(fn(request, response, next)).catch(next);
  };
}

export function gamesRoutes(): Router {
  const router = Router();

  // GET /games/:id - finished game metadata + moves
  router.get("/:id", asyncHandler((_request: Request, response: Response) => {
    // TODO: Implement finished game metadata + moves
    response.status(501).send({ error: "not_implemented", message: "Game details not yet implemented" });
  }));

  // GET /games/:id/pgn - PGN export
  router.get("/:id/pgn", asyncHandler((_request: Request, response: Response) => {
    // TODO: Implement PGN export
    response.status(501).send({ error: "not_implemented", message: "PGN export not yet implemented" });
  }));

  return router;
}