/**
 * Game Service - Business logic for game lifecycle and move handling.
 * Orchestrates Game domain, Clock domain, Redis persistence, and GameActor sequencing.
 * Supports horizontal scaling via game ownership and pub/sub.
 */
import { Game } from "../domain/game.js";
import { Clock } from "../domain/clock.js";
import { getRatingService } from "./ratingService.js";
import { getGameOwnership } from "./gameOwnership.js";
import { getPubSub } from "../redis/pubsub.js";
import type { GameSnapshot, AppliedMove, MoveCommand, ResignSuccess, DrawOfferSuccess, DrawAcceptSuccess, DrawDeclineSuccess, TimeControl, Player } from "../domain/types.js";
import type { GameResult } from "../domain/result.js";
import { createLogger } from "../lib/logger.js";
import { RedisKeys } from "../redis/keys.js";
import { getGameActor } from "./gameActor.js";
import { getGameRegistry } from "./gameRegistry.js";
import { getTimeoutWorker } from "../workers/timeoutWorker.js";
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
  private readonly ownership = getGameOwnership();
  private readonly pubsub = getPubSub();
  private readonly gameClocks = new Map<string, Clock>();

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
    // Claim ownership before creating game
    const owned = await this.ownership.claim(gameId);
    if (!owned) {
      throw new Error(`Could not claim ownership for game ${gameId}`);
    }

    // Start ownership renewal
    this.ownership.startRenewal(gameId);

    const game = Game.create({
      id: gameId,
      white,
      black,
      timeControl,
    });

    // Create and start clock
    const clock = Clock.create(timeControl);
    clock.start();
    this.gameClocks.set(gameId, clock);

    // Schedule initial timeout
    const deadline = clock.flagDeadline();
    if (deadline !== null) {
      const deadlineMs = Number(deadline / 1_000_000n); // Convert ns to ms
      await getTimeoutWorker().schedule(gameId, deadlineMs);
    }

    // Cache in registry
    this.registry.create(game);

    // Save initial state to Redis
    await this.registry.save(game);

    // Subscribe to game events and commands
    await this.pubsub.subscribeToGameEvents(gameId);
    await this.pubsub.subscribeToCommands(gameId);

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

    // Get current clocks
    const clock = this.gameClocks.get(gameId);
    const currentClocks = clock
      ? { whiteMs: clock.remaining("w"), blackMs: clock.remaining("b") }
      : { whiteMs: snapshot.timeControl.initialMs, blackMs: snapshot.timeControl.initialMs };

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
      clocks: currentClocks,
      startedAt: snapshot.startedAt,
    };

    connection.sendServerMessage(stateMessage);
    logger.debug({ userId, gameId }, "Game state sent on join");
  }

  /** Handle a move command */
  async handleMove(userId: string, gameId: string, move: string, ply: number): Promise<AppliedMove | null> {
    // Use routeCommand for cross-instance routing
    return this.actor.routeCommand<AppliedMove | null>(gameId, {
      type: "move",
      userId,
      payload: { move, ply },
    });
  }

  /** Handle resignation */
  async handleResign(userId: string, gameId: string): Promise<ResignSuccess | null> {
    return this.actor.routeCommand<ResignSuccess | null>(gameId, {
      type: "resign",
      userId,
      payload: {},
    });
  }

  /** Handle draw offer */
  async handleDrawOffer(userId: string, gameId: string): Promise<DrawOfferSuccess | null> {
    return this.actor.routeCommand<DrawOfferSuccess | null>(gameId, {
      type: "draw.offer",
      userId,
      payload: {},
    });
  }

  /** Handle draw acceptance */
  async handleDrawAccept(userId: string, gameId: string): Promise<DrawAcceptSuccess | null> {
    return this.actor.routeCommand<DrawAcceptSuccess | null>(gameId, {
      type: "draw.accept",
      userId,
      payload: {},
    });
  }

  /** Handle draw decline */
  async handleDrawDecline(userId: string, gameId: string): Promise<DrawDeclineSuccess | null> {
    return this.actor.routeCommand<DrawDeclineSuccess | null>(gameId, {
      type: "draw.decline",
      userId,
      payload: {},
    });
  }

  /** Handle game join command (for routed commands) */
  async handleJoinCommand(userId: string, gameId: string): Promise<void> {
    return this.actor.routeCommand<void>(gameId, {
      type: "join",
      userId,
      payload: {},
    });
  }

  /** Execute move locally (called by owner instance) */
  async executeMove(gameId: string, userId: string, move: string, ply: number): Promise<AppliedMove | null> {
    return this.actor.enqueue(gameId, async () => {
      const game = await this.registry.getOrThrow(gameId);
      const command: MoveCommand = { userId, move, ply };
      const result = game.applyMove(command);

      if (!result.ok) {
        logger.debug({ userId, gameId, move, ply, code: result.code }, "Move rejected");
        return null;
      }

      // Switch turn on clock
      const clock = this.gameClocks.get(gameId);
      if (clock) {
        clock.switchTurn();

        // Reschedule timeout with new deadline
        const deadline = clock.flagDeadline();
        if (deadline !== null) {
          const deadlineMs = Number(deadline / 1_000_000n);
          await getTimeoutWorker().schedule(gameId, deadlineMs);
        }
      }

      // Save updated state
      await this.registry.save(game);

      // Broadcast move to both players with current clocks
      await this.broadcastGameMove(gameId, result);

      // Check for game end
      if (result.result) {
        await this.endGame(gameId, result.result);
      }

      return result;
    });
  }

  /** Execute resignation locally */
  async executeResign(gameId: string, userId: string): Promise<ResignSuccess | null> {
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

  /** Execute draw offer locally */
  async executeDrawOffer(gameId: string, userId: string): Promise<DrawOfferSuccess | null> {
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

  /** Execute draw acceptance locally */
  async executeDrawAccept(gameId: string, userId: string): Promise<DrawAcceptSuccess | null> {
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

  /** Execute draw decline locally */
  async executeDrawDecline(gameId: string, userId: string): Promise<DrawDeclineSuccess | null> {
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

  /** Execute game join locally */
  async executeJoin(gameId: string, userId: string): Promise<void> {
    // Join doesn't mutate state, just verifies access
    await this.registry.getOrThrow(gameId);
    logger.debug({ userId, gameId }, "Join command executed");
  }

  /** Handle timeout - called by TimeoutWorker via GameActor */
  async handleTimeout(gameId: string): Promise<void> {
    // Verify we own this game before processing timeout
    const isOwner = await this.ownership.isOwner(gameId);
    if (!isOwner) {
      logger.debug({ gameId }, "Timeout triggered but not owner, skipping");
      return;
    }

    // Verify game exists
    await this.registry.getOrThrow(gameId);
    const clock = this.gameClocks.get(gameId);

    if (!clock) {
      logger.warn({ gameId }, "Timeout triggered but no clock found");
      return;
    }

    // Re-check: has the current player's flag actually fallen?
    const currentTurn = clock.getTurn();
    const remainingMs = clock.remaining(currentTurn);

    if (remainingMs > 0) {
      // Clock was refreshed by a move - reschedule timeout
      const deadline = clock.flagDeadline();
      if (deadline !== null) {
        const deadlineMs = Number(deadline / 1_000_000n);
        await getTimeoutWorker().schedule(gameId, deadlineMs);
      }
      return;
    }

    // Flag has fallen - current player loses on time
    const loser = currentTurn;
    const result = loser === "w"
      ? { result: "0-1" as const, reason: "timeout" as const, winner: "b" as const }
      : { result: "1-0" as const, reason: "timeout" as const, winner: "w" as const };

    logger.info({ gameId, loser, reason: "timeout" }, "Game ended by timeout");

    await this.endGame(gameId, result);
  }

  /** Handle abandonment - called by AbandonmentWorker via GameActor */
  async handleAbandonment(gameId: string, userId: string): Promise<void> {
    // Verify we own this game
    const isOwner = await this.ownership.isOwner(gameId);
    if (!isOwner) {
      logger.debug({ gameId }, "Abandonment triggered but not owner, skipping");
      return;
    }

    const game = await this.registry.getOrThrow(gameId);
    const snapshot = game.toSnapshot();

    // Determine which player abandoned
    const isWhite = snapshot.white.id === userId;
    const isBlack = snapshot.black.id === userId;

    if (!isWhite && !isBlack) {
      logger.warn({ gameId, userId }, "Abandonment for non-participant");
      return;
    }

    // Abandoning player loses
    const result = isWhite
      ? { result: "0-1" as const, reason: "abandonment" as const, winner: "b" as const }
      : { result: "1-0" as const, reason: "abandonment" as const, winner: "w" as const };

    logger.info({ gameId, userId, reason: "abandonment" }, "Game ended by abandonment");

    await this.endGame(gameId, result);
  }

  /** End a game and persist to database */
  private async endGame(gameId: string, result: GameResult): Promise<void> {
    // Verify game exists
    const game = await this.registry.getOrThrow(gameId);
    const snapshot = game.toSnapshot();
    const clock = this.gameClocks.get(gameId);

    // Cancel timeout
    await getTimeoutWorker().cancel(gameId);

    // Get final clocks
    const finalClocks = clock
      ? { whiteMs: clock.remaining("w"), blackMs: clock.remaining("b") }
      : { whiteMs: 0, blackMs: 0 };

    logger.info({ gameId, result }, "Game ended");

    // Broadcast game end with final clocks
    const endMessage: ServerGameEndMessage = {
      type: "game.end",
      gameId,
      result: { result: result.result, reason: result.reason, winner: result.winner },
      clocks: finalClocks,
    };
    await this.broadcastToGame(gameId, endMessage);

    // Apply rating changes
    try {
      const ratingService = getRatingService();
      await ratingService.applyGameResult(
        gameId,
        snapshot.white.id,
        snapshot.black.id,
        snapshot.timeControl,
        result,
      );
    } catch (error) {
      logger.error({ gameId, err: error }, "Failed to apply rating changes");
      // Don't throw - game is already ended, ratings can be reconciled later
    }

    // Clean up
    await this.cleanupGame(gameId);
  }

  /** Broadcast a move to all players in a game */
  private async broadcastGameMove(gameId: string, result: AppliedMove): Promise<void> {
    const clock = this.gameClocks.get(gameId);
    const currentClocks = clock
      ? { whiteMs: clock.remaining("w"), blackMs: clock.remaining("b") }
      : { whiteMs: 0, blackMs: 0 };

    const message: ServerGameMoveMessage = {
      type: "game.move",
      gameId,
      ply: result.ply,
      uci: result.uci,
      san: result.san,
      clocks: currentClocks,
    };
    await this.broadcastToGame(gameId, message);
  }

  /** Broadcast a message to all connections in a game via pub/sub */
  private async broadcastToGame(gameId: string, message: object): Promise<void> {
    await this.pubsub.publishGameEvent(gameId, {
      type: message["type" as keyof object] as "game.move" | "game.end" | "game.draw.offered" | "game.state" | "opponent.status",
      gameId,
      payload: message,
    });
  }

  /** Clean up game resources */
  private async cleanupGame(gameId: string): Promise<void> {
    // Stop ownership renewal
    this.ownership.stopRenewal(gameId);

    // Release ownership
    await this.ownership.release(gameId);

    // Unsubscribe from pub/sub
    await this.pubsub.unsubscribeFromGameEvents(gameId);
    await this.pubsub.unsubscribeFromCommands(gameId);

    this.registry.evict(gameId);
    this.gameClocks.delete(gameId);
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

// Export for handlers (only public methods)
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
  handleTimeout: (gameId: string) => getGameService().handleTimeout(gameId),
  handleAbandonment: (gameId: string, userId: string) => getGameService().handleAbandonment(gameId, userId),
  saveHotState: (gameId: string) => getGameService().saveHotState(gameId),
  loadHotState: (gameId: string) => getGameService().loadHotState(gameId),
  // Internal execution methods for routed commands
  executeMove: (gameId: string, userId: string, move: string, ply: number) =>
    getGameService().executeMove(gameId, userId, move, ply),
  executeResign: (gameId: string, userId: string) =>
    getGameService().executeResign(gameId, userId),
  executeDrawOffer: (gameId: string, userId: string) =>
    getGameService().executeDrawOffer(gameId, userId),
  executeDrawAccept: (gameId: string, userId: string) =>
    getGameService().executeDrawAccept(gameId, userId),
  executeDrawDecline: (gameId: string, userId: string) =>
    getGameService().executeDrawDecline(gameId, userId),
  executeJoin: (gameId: string, userId: string) =>
    getGameService().executeJoin(gameId, userId),
};