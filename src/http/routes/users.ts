import { Router, type Request, type Response, type NextFunction } from "express";

// Wrapper to catch async errors and pass to Express error handler
function asyncHandler(fn: (request: Request, response: Response, next: NextFunction) => void | Promise<void>) {
  return (request: Request, response: Response, next: NextFunction): void => {
    Promise.resolve(fn(request, response, next)).catch(next);
  };
}

export function usersRoutes(): Router {
  const router = Router();

  // GET /users/:id - profile and ratings
  router.get("/:id", asyncHandler((_request: Request, response: Response) => {
    // TODO: Implement user profile and ratings
    response.status(501).send({ error: "not_implemented", message: "User profile not yet implemented" });
  }));

  // GET /users/:id/games?cursor= - keyset-paginated finished games
  router.get("/:id/games", asyncHandler((_request: Request, response: Response) => {
    // TODO: Implement user games history with keyset pagination
    response.status(501).send({ error: "not_implemented", message: "User games history not yet implemented" });
  }));

  return router;
}