/**
 * Game Service - Business logic for game lifecycle and move handling.
 * Orchestrates Game domain, Redis persistence, and GameActor sequencing.
 */
import { Game } from "../domain/game.js";
import type { GameSnapshot, AppliedMove, MoveCommand, ResignSuccess, DrawOfferSuccess, DrawAcceptSuccess, DrawDeclineSuccess, TimeControl, Player } from "../domain/types.js";
import type { GameResult } from "../domain/result.js";
import { createLogger } from "../lib/logger.js";
import { RedisKeys } from "../redis/keys.js";
import { getGameActor } from "./gameActor.js";
import { getGameRegistry } from "./gameRegistry.js";
import type { Connection } from "../ws/connection.js";
import type { ServerGameStateMessage, ServerGameMoveMessage, ServerGameEndMessage, ServerGameDrawOfferedMessage } from "../ws/protocol.js";
import type { Redis } from "ioredis";

const logger = createLogger({ level: "info" });

export interface GameServiceDeps {
  redis: Redis;
}

export class GameService {
  private readonly deps: GameServiceDeps;
  private readonly actor = getGameActor();
  private readonly registry = getGameRegistry();

  constructor(deps: GameServiceDeps) {
    this.deps = deps;
  }

  /** Create a new game */
  async createGame(
    gameId: string,
    white: Player,
    black: Player,
    timeControl: TimeControl,
  ): Promise<GameSnapshot> {
    const game = Game.create({
      id: gameId,
      white,
      black,
      timeControl,
    });

    // Cache in registry
    this.registry.create(game);

    // Save initial state to Redis
    await this.registry.save(game);

    // Track players in Redis for presence
    await this.deps.redis.sadd(RedisKeys.gamePlayers(gameId), white.id, black.id);

    logger.info({ gameId, white: white.id, black: black.id }, "Game created");
    return game.toSnapshot();
  }

  /** Handle game join / reconnect */
  async handleGameJoin(userId: string, gameId: string, connection: Connection): Promise<void> {
    const game = await this.registry.getOrThrow(gameId);
    const snapshot = game.toSnapshot();

    // Verify user is a participant
    const isWhite = snapshot.white.id === userId;
    const isBlack = snapshot.black.id === userId;
    if (!isWhite && !isBlack) {
      connection.sendError("not_participant", "Not a participant in this game");
      return;
    }

    // Build game state message with current clocks (placeholder for Phase 7)
    const clocks = { whiteMs: snapshot.timeControl.initialMs, blackMs: snapshot.timeControl.initialMs };
    const publicView = game.toPublicView();

    const stateMessage: ServerGameStateMessage = {
      type: "game.state",
      gameId: snapshot.id,
      white: snapshot.white,
      black: snapshot.black,
      timeControl: snapshot.timeControl,
      fen: snapshot.fen,
      ply: snapshot.ply,
      turn: publicView.turn,
      status: snapshot.status,
      result: snapshot.result
        ? { result: snapshot.result.result, reason: snapshot.result.reason, winner: snapshot.result.winner }
        : null,
      moves: snapshot.moves.map((m) => ({ ply: m.ply, san: m.san, uci: m.uci })),
      drawOffer: snapshot.drawOffer,
      legalMoves: publicView.legalMoves,
      clocks,
      startedAt: snapshot.startedAt,
    };

    connection.sendServerMessage(stateMessage);
    logger.debug({ userId, gameId }, "Game state sent on join");
  }

  /** Handle a move command */
  async handleMove(userId: string, gameId: string, move: string, ply: number): Promise<AppliedMove | null> {
    return this.actor.enqueue(gameId, async () => {
      const game = await this.registry.getOrThrow(gameId);
      const command: MoveCommand = { userId, move, ply };
      const result = game.applyMove(command);

      if (!result.ok) {
        logger.debug({ userId, gameId, move, ply, code: result.code }, "Move rejected");
        return null; // Caller will send error
      }

      // Save updated state
      await this.registry.save(game);

      // Broadcast move to both players
      await this.broadcastGameMove(gameId, result);

      // Check for game end
      if (result.result) {
        await this.endGame(gameId, result.result);
      }

      return result;
    });
  }

  /** Handle resignation */
  async handleResign(userId: string, gameId: string): Promise<ResignSuccess | null> {
    return this.actor.enqueue(gameId, async () => {
      const game = await this.registry.getOrThrow(gameId);
      const result = game.resign(userId);

      if (!result.ok) {
        logger.debug({ userId, gameId, code: result.code }, "Resign rejected");
        return null;
      }

      await this.registry.save(game);
      await this.endGame(gameId, result.result);
      return result;
    });
  }

  /** Handle draw offer */
  async handleDrawOffer(userId: string, gameId: string): Promise<DrawOfferSuccess | null> {
    return this.actor.enqueue(gameId, async () => {
      const game = await this.registry.getOrThrow(gameId);
      const result = game.offerDraw(userId);

      if (!result.ok) {
        logger.debug({ userId, gameId, code: result.code }, "Draw offer rejected");
        return null;
      }

      await this.registry.save(game);

      // Broadcast draw offer to opponent
      const message: ServerGameDrawOfferedMessage = {
        type: "game.draw.offered",
        gameId,
        by: result.by,
      };
      await this.broadcastToGame(gameId, message);

      return result;
    });
  }

  /** Handle draw acceptance */
  async handleDrawAccept(userId: string, gameId: string): Promise<DrawAcceptSuccess | null> {
    return this.actor.enqueue(gameId, async () => {
      const game = await this.registry.getOrThrow(gameId);
      const result = game.acceptDraw(userId);

      if (!result.ok) {
        logger.debug({ userId, gameId, code: result.code }, "Draw accept rejected");
        return null;
      }

      await this.registry.save(game);
      await this.endGame(gameId, result.result);
      return result;
    });
  }

  /** Handle draw decline */
  async handleDrawDecline(userId: string, gameId: string): Promise<DrawDeclineSuccess | null> {
    return this.actor.enqueue(gameId, async () => {
      const game = await this.registry.getOrThrow(gameId);
      const result = game.declineDraw(userId);

      if (!result.ok) {
        logger.debug({ userId, gameId, code: result.code }, "Draw decline rejected");
        return null;
      }

      await this.registry.save(game);
      return result;
    });
  }

  /** End a game and persist to database */
  private async endGame(gameId: string, result: GameResult): Promise<void> {
    await this.registry.getOrThrow(gameId);

    // TODO: Phase 2 integration - persist to PostgreSQL via gameRepo.insertFinishedGame
    // For now, just log and clean up
    logger.info({ gameId, result }, "Game ended");

    // Broadcast game end
    const endMessage: ServerGameEndMessage = {
      type: "game.end",
      gameId,
      result: { result: result.result, reason: result.reason, winner: result.winner },
      clocks: { whiteMs: 0, blackMs: 0 }, // TODO: Phase 7 - actual clocks
    };
    await this.broadcastToGame(gameId, endMessage);

    // Clean up
    await this.cleanupGame(gameId);
  }

  /** Broadcast a move to all players in a game */
  private async broadcastGameMove(gameId: string, result: AppliedMove): Promise<void> {
    // TODO: Phase 7 - get actual clocks
    const message: ServerGameMoveMessage = {
      type: "game.move",
      gameId,
      ply: result.ply,
      uci: result.uci,
      san: result.san,
      clocks: { whiteMs: 0, blackMs: 0 },
    };
    await this.broadcastToGame(gameId, message);
  }

  /** Broadcast a message to all connections in a game */
  private async broadcastToGame(gameId: string, message: object): Promise<void> {
    // Get player IDs from Redis
    const playerIds = await this.deps.redis.smembers(RedisKeys.gamePlayers(gameId));
    for (const _userId of playerIds) {
      // TODO: Use connection registry to send directly
      // For now, publish to Redis pub/sub for cross-instance delivery
      await this.deps.redis.publish(RedisKeys.gameEvents(gameId), JSON.stringify(message));
    }
  }

  /** Clean up game resources */
  private async cleanupGame(gameId: string): Promise<void> {
    this.registry.evict(gameId);
    await this.deps.redis.del(RedisKeys.gameState(gameId));
    await this.deps.redis.del(RedisKeys.gamePlayers(gameId));
    // TODO: Clean up presence keys
  }

  /** Save hot state to Redis (called periodically) */
  async saveHotState(gameId: string): Promise<void> {
    const game = await this.registry.get(gameId);
    if (game) {
      await this.registry.save(game);
    }
  }

  /** Load hot state from Redis */
  async loadHotState(gameId: string): Promise<GameSnapshot | null> {
    return this.registry.loadFromRedis(gameId);
  }
}

// Singleton instance
let gameServiceInstance: GameService | null = null;

export function createGameService(deps: GameServiceDeps): GameService {
  if (!gameServiceInstance) {
    gameServiceInstance = new GameService(deps);
  }
  return gameServiceInstance;
}

export function getGameService(): GameService {
  if (!gameServiceInstance) {
    throw new Error("GameService not initialized");
  }
  return gameServiceInstance;
}

// Export for handlers
export const gameService = {
  createGame: (gameId: string, white: Player, black: Player, timeControl: TimeControl) =>
    getGameService().createGame(gameId, white, black, timeControl),
  handleGameJoin: (userId: string, gameId: string, connection: Connection) =>
    getGameService().handleGameJoin(userId, gameId, connection),
  handleMove: (userId: string, gameId: string, move: string, ply: number) =>
    getGameService().handleMove(userId, gameId, move, ply),
  handleResign: (userId: string, gameId: string) =>
    getGameService().handleResign(userId, gameId),
  handleDrawOffer: (userId: string, gameId: string) =>
    getGameService().handleDrawOffer(userId, gameId),
  handleDrawAccept: (userId: string, gameId: string) =>
    getGameService().handleDrawAccept(userId, gameId),
  handleDrawDecline: (userId: string, gameId: string) =>
    getGameService().handleDrawDecline(userId, gameId),
  saveHotState: (gameId: string) => getGameService().saveHotState(gameId),
  loadHotState: (gameId: string) => getGameService().loadHotState(gameId),
};