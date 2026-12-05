import { Router, type Request, type Response, type NextFunction } from "express";
import { getGameById, getGameMoves } from "../../db/repos/gameRepo.js";
import { gameIdParamSchema } from "../schemas.js";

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

export function gamesRoutes(): Router {
  const router = Router();

  // GET /games/:id - finished game metadata + moves
  router.get(
    "/:id",
    validateParams(gameIdParamSchema),
    asyncHandler(async (request: Request, response: Response) => {
      const { id } = gameIdParamSchema.parse(request.params);
      const game = await getGameById(id);

      if (!game) {
        response.status(404).send({ error: "not_found", message: "Game not found" });
        return;
      }

      if (game.status !== "finished") {
        response.status(400).send({ error: "invalid_state", message: "Game is not finished" });
        return;
      }

      const moves = await getGameMoves(id);

      response.send({
        ...game,
        moves,
      });
    }),
  );

  // GET /games/:id/pgn - PGN export
  router.get(
    "/:id/pgn",
    validateParams(gameIdParamSchema),
    asyncHandler(async (request: Request, response: Response) => {
      const { id } = gameIdParamSchema.parse(request.params);
      const game = await getGameById(id);

      if (!game) {
        response.status(404).send({ error: "not_found", message: "Game not found" });
        return;
      }

      if (game.status !== "finished") {
        response.status(400).send({ error: "invalid_state", message: "Game is not finished" });
        return;
      }

      if (!game.pgn) {
        response.status(404).send({ error: "not_found", message: "PGN not available for this game" });
        return;
      }

      response.setHeader("Content-Type", "application/x-chess-pgn");
      response.setHeader("Content-Disposition", `attachment; filename="game-${id}.pgn"`);
      response.send(game.pgn);
    }),
  );

  return router;
}