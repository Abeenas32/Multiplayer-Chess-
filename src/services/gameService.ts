/**
 * Game Service - Business logic for game lifecycle and move handling.
 * Orchestrates Game domain, Clock domain, Redis persistence, and GameActor sequencing.
 *
 * Command flow: handleX() runs the command locally when this instance owns the
 * game (no pub/sub hop) and otherwise routes it to the owner via pub/sub. The
 * owner runs executeX() inside the GameActor queue (single writer per game).
 */
import { Game } from "../domain/game.js";
import { Clock } from "../domain/clock.js";
import { getRatingService } from "./ratingService.js";
import { getGameOwnership } from "./gameOwnership.js";
import { getPubSub } from "../redis/pubsub.js";
import type {
  GameSnapshot,
  AppliedMove,
  DomainFailure,
  MoveCommand,
  ResignSuccess,
  DrawOfferSuccess,
  DrawAcceptSuccess,
  DrawDeclineSuccess,
  TimeControl,
  Player,
} from "../domain/types.js";
import type { GameResult } from "../domain/result.js";
import { getBucket } from "../domain/rating.js";
import { createLogger } from "../lib/logger.js";
import { GAME_STATE_TTL_SECONDS, RedisKeys } from "../redis/keys.js";
import { runScript } from "../redis/scripts.js";
import { getGameActor } from "./gameActor.js";
import { getGameRegistry, type PersistedClock } from "./gameRegistry.js";
import { getTimeoutWorker } from "../workers/timeoutWorker.js";
import { insertFinishedGame } from "../db/repos/gameRepo.js";
import { trackGameCreated, trackGameFinished, trackMove } from "../http/plugins/metrics.js";
import type { Connection } from "../ws/connection.js";
import type {
  ServerMessage,
  ServerGameStateMessage,
  ServerGameMoveMessage,
  ServerGameEndMessage,
  ServerGameDrawOfferedMessage,
  ServerOpponentStatusMessage,
} from "../ws/protocol.js";
import type { Redis } from "ioredis";

const logger = createLogger();

export type CommandOutcome<T> = T | DomainFailure;

export interface GameServiceDeps {
  redis: Redis;
}

function timeoutFailure(): DomainFailure {
  return { ok: false, code: "game_over", message: "flag fell before the move arrived" };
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
    this.ownership.onLost((gameId) => {
      this.registry.evict(gameId);
      this.gameClocks.delete(gameId);
      this.pubsub.unsubscribeFromCommands(gameId).catch((error: unknown) => {
        logger.warn({ gameId, err: error }, "Failed to stop listening for commands");
      });
    });
  }

  // ============ Creation & join ============

  async createGame(
    gameId: string,
    white: Player,
    black: Player,
    timeControl: TimeControl,
    rated = true,
  ): Promise<GameSnapshot> {
    const owned = await this.ownership.claim(gameId);
    if (!owned) {
      throw new Error(`Could not claim ownership for game ${gameId}`);
    }
    this.ownership.startRenewal(gameId);

    const game = Game.create({ id: gameId, white, black, timeControl, rated });
    const clock = Clock.create(timeControl);
    clock.start();
    this.gameClocks.set(gameId, clock);
    this.registry.create(game);

    await Promise.all([
      this.registry.save(game, this.persistClock(clock)),
      this.scheduleFlag(gameId, clock),
      this.pubsub.subscribeToGameEvents(gameId),
      this.pubsub.subscribeToCommands(gameId),
      this.deps.redis.sadd(RedisKeys.gamePlayers(gameId), white.id, black.id),
      this.deps.redis.set(RedisKeys.gameOf(white.id), gameId, "EX", GAME_STATE_TTL_SECONDS),
      this.deps.redis.set(RedisKeys.gameOf(black.id), gameId, "EX", GAME_STATE_TTL_SECONDS),
    ]);

    trackGameCreated(getBucket(timeControl));
    logger.info({ gameId, white: white.id, black: black.id }, "Game created");
    return game.toSnapshot();
  }

  /** Whether they have a game whose clock is still running, on any instance. */
  async isPlaying(userId: string): Promise<boolean> {
    const gameId = await this.deps.redis.get(RedisKeys.gameOf(userId));
    if (!gameId) return false;
    const game = await this.registry.peek(gameId);
    return game?.toSnapshot().status === "active";
  }

  /** game.join / reconnect: verify, attach socket to the game, send full state. */
  async handleGameJoin(userId: string, gameId: string, connection: Connection): Promise<void> {
    const game = this.ownership.isOwnedLocally(gameId)
      ? await this.registry.get(gameId)
      : await this.registry.peek(gameId);
    if (!game) {
      connection.sendError("game_not_found", "Game not found or already finished");
      return;
    }
    const snapshot = game.toSnapshot();
    if (snapshot.white.id !== userId && snapshot.black.id !== userId) {
      connection.sendError("not_participant", "Not a participant in this game");
      return;
    }

    connection.setCurrentGameId(gameId);
    // Any instance holding a player's socket must receive the game's events
    await this.pubsub.subscribeToGameEvents(gameId);

    const clocks = await this.currentClocks(gameId, snapshot);
    const publicView = game.toPublicView();
    const stateMessage: ServerGameStateMessage = {
      type: "game.state",
      gameId: snapshot.id,
      white: snapshot.white,
      black: snapshot.black,
      timeControl: snapshot.timeControl,
      rated: snapshot.rated,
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

    await this.setPresence(userId, gameId, "connected");
    logger.debug({ userId, gameId }, "Game state sent on join");
  }

  /** Socket for a player in an active game went away (grace period starts). */
  async handlePlayerDisconnected(userId: string, gameId: string): Promise<void> {
    if (!(await this.deps.redis.exists(RedisKeys.gameState(gameId)))) return;
    await this.setPresence(userId, gameId, "disconnected");
  }

  private async setPresence(userId: string, gameId: string, status: "connected" | "disconnected"): Promise<void> {
    const key = RedisKeys.presence(userId, gameId);
    const pipeline = this.deps.redis.pipeline();
    if (status === "connected") {
      pipeline.hset(key, { status, disconnectedAt: "" });
    } else {
      pipeline.hset(key, { status, disconnectedAt: Date.now().toString() });
    }
    // Generous TTL: the abandonment worker, not expiry, ends the grace period
    pipeline.expire(key, 120);
    await pipeline.exec();

    const message: ServerOpponentStatusMessage = { type: "opponent.status", gameId, status };
    await this.broadcastToGame(gameId, message);
  }

  // ============ Commands (entry points from WS handlers) ============

  handleMove(userId: string, gameId: string, move: string, ply: number): Promise<CommandOutcome<AppliedMove>> {
    if (this.ownership.isOwnedLocally(gameId)) return this.executeMove(gameId, userId, move, ply);
    return this.actor.routeCommand(gameId, { type: "move", userId, payload: { move, ply } });
  }

  handleResign(userId: string, gameId: string): Promise<CommandOutcome<ResignSuccess>> {
    if (this.ownership.isOwnedLocally(gameId)) return this.executeResign(gameId, userId);
    return this.actor.routeCommand(gameId, { type: "resign", userId, payload: {} });
  }

  handleDrawOffer(userId: string, gameId: string): Promise<CommandOutcome<DrawOfferSuccess>> {
    if (this.ownership.isOwnedLocally(gameId)) return this.executeDrawOffer(gameId, userId);
    return this.actor.routeCommand(gameId, { type: "draw.offer", userId, payload: {} });
  }

  handleDrawAccept(userId: string, gameId: string): Promise<CommandOutcome<DrawAcceptSuccess>> {
    if (this.ownership.isOwnedLocally(gameId)) return this.executeDrawAccept(gameId, userId);
    return this.actor.routeCommand(gameId, { type: "draw.accept", userId, payload: {} });
  }

  handleDrawDecline(userId: string, gameId: string): Promise<CommandOutcome<DrawDeclineSuccess>> {
    if (this.ownership.isOwnedLocally(gameId)) return this.executeDrawDecline(gameId, userId);
    return this.actor.routeCommand(gameId, { type: "draw.decline", userId, payload: {} });
  }

  // ============ Owner-side execution (inside the GameActor) ============

  executeMove(gameId: string, userId: string, move: string, ply: number): Promise<CommandOutcome<AppliedMove>> {
    return this.actor.enqueue(gameId, async () => {
      const startedAt = performance.now();
      const game = await this.registry.getOrThrow(gameId);
      const clock = await this.getClock(gameId);

      // A move that arrives after the mover's flag fell loses on time,
      // even if the timeout worker has not fired yet.
      if (clock && game.toSnapshot().status === "active" && clock.remaining(game.turn()) <= 0) {
        const result = game.flag(game.turn());
        if (result) await this.endGame(game, result);
        return timeoutFailure();
      }

      const command: MoveCommand = { userId, move, ply };
      const result = game.applyMove(command);
      if (!result.ok) {
        logger.debug({ userId, gameId, move, ply, code: result.code }, "Move rejected");
        return result;
      }
      // Idempotent replay of an already-applied move: no state change
      if (result.duplicate) return result;

      if (clock && !result.result) clock.switchTurn();

      await Promise.all([
        this.registry.save(game, clock ? this.persistClock(clock) : undefined),
        result.result ? Promise.resolve() : clock ? this.scheduleFlag(gameId, clock) : Promise.resolve(),
        this.broadcastGameMove(gameId, result, clock),
      ]);

      if (result.result) {
        await this.endGame(game, result.result);
      }

      trackMove(getBucket(game.toSnapshot().timeControl), (performance.now() - startedAt) / 1000);
      return result;
    });
  }

  executeResign(gameId: string, userId: string): Promise<CommandOutcome<ResignSuccess>> {
    return this.actor.enqueue(gameId, async () => {
      const game = await this.registry.getOrThrow(gameId);
      const result = game.resign(userId);
      if (!result.ok) return result;
      await this.endGame(game, result.result);
      return result;
    });
  }

  executeDrawOffer(gameId: string, userId: string): Promise<CommandOutcome<DrawOfferSuccess>> {
    return this.actor.enqueue(gameId, async () => {
      const game = await this.registry.getOrThrow(gameId);
      const result = game.offerDraw(userId);
      if (!result.ok) return result;

      const message: ServerGameDrawOfferedMessage = { type: "game.draw.offered", gameId, by: result.by };
      await Promise.all([this.registry.save(game), this.broadcastToGame(gameId, message)]);
      return result;
    });
  }

  executeDrawAccept(gameId: string, userId: string): Promise<CommandOutcome<DrawAcceptSuccess>> {
    return this.actor.enqueue(gameId, async () => {
      const game = await this.registry.getOrThrow(gameId);
      const result = game.acceptDraw(userId);
      if (!result.ok) return result;
      await this.endGame(game, result.result);
      return result;
    });
  }

  executeDrawDecline(gameId: string, userId: string): Promise<CommandOutcome<DrawDeclineSuccess>> {
    return this.actor.enqueue(gameId, async () => {
      const game = await this.registry.getOrThrow(gameId);
      const result = game.declineDraw(userId);
      if (!result.ok) return result;
      await this.registry.save(game);
      return result;
    });
  }

  /** Join doesn't mutate state, just verifies the game exists on the owner */
  async executeJoin(gameId: string, userId: string): Promise<void> {
    await this.registry.getOrThrow(gameId);
    logger.debug({ userId, gameId }, "Join command executed");
  }

  /** Called by TimeoutWorker inside the GameActor. Re-checks the flag. */
  async handleTimeout(gameId: string): Promise<void> {
    const game = await this.registry.get(gameId);
    if (!game || game.toSnapshot().status !== "active") return;

    const clock = await this.getClock(gameId);
    if (!clock) {
      logger.warn({ gameId }, "Timeout triggered but no clock found");
      return;
    }

    const side = game.turn();
    if (clock.remaining(side) > 0) {
      // A move refreshed the clock in the meantime - reschedule
      await this.scheduleFlag(gameId, clock);
      return;
    }

    const result = game.flag(side);
    if (!result) return;
    logger.info({ gameId, loser: side, reason: "timeout" }, "Game ended by timeout");
    await this.endGame(game, result);
  }

  /** Called by AbandonmentWorker inside the GameActor. */
  async handleAbandonment(gameId: string, userId: string): Promise<void> {
    const game = await this.registry.get(gameId);
    if (!game) return;

    // The player may have come back just as the grace period ended
    const presence = await this.deps.redis.hget(RedisKeys.presence(userId, gameId), "status");
    if (presence === "connected") return;

    const result = game.abandon(userId);
    if (!result) return;
    logger.info({ gameId, userId, reason: "abandonment" }, "Game ended by abandonment");
    await this.endGame(game, result);
  }

  // ============ Game end ============

  /** Broadcast the result, persist to Postgres, update ratings, free hot state. */
  private async endGame(game: Game, result: GameResult): Promise<void> {
    const snapshot = game.toSnapshot();
    const gameId = snapshot.id;
    const clock = this.gameClocks.get(gameId);
    const finalClocks = clock
      ? { whiteMs: clock.remaining("w"), blackMs: clock.remaining("b") }
      : { whiteMs: 0, blackMs: 0 };

    await getTimeoutWorker().cancel(gameId);
    // Free both players before they hear the result. Only from this game: they
    // may have been matched into another since.
    await Promise.all(
      [snapshot.white.id, snapshot.black.id].map((id) =>
        runScript(this.deps.redis, "releaseOwnership", [RedisKeys.gameOf(id)], [gameId]),
      ),
    );

    const endMessage: ServerGameEndMessage = {
      type: "game.end",
      gameId,
      result: { result: result.result, reason: result.reason, winner: result.winner },
      clocks: finalClocks,
    };
    await this.broadcastToGame(gameId, endMessage);
    await this.saveFinished(game, result);
  }

  /**
   * Save a recovered game whose first save failed. False if it is still being
   * played, and so needs its commands listened for instead.
   */
  async saveIfFinished(gameId: string): Promise<boolean> {
    return getGameActor().enqueue(gameId, async () => {
      const game = await this.registry.get(gameId);
      const result = game?.toSnapshot().result;
      if (!game || !result) return false;
      await this.saveFinished(game, result, true);
      return true;
    });
  }

  private async saveFinished(game: Game, result: GameResult, retry = false): Promise<void> {
    const snapshot = game.toSnapshot();
    const gameId = snapshot.id;

    // Cold storage: one transaction for the game, its moves and the ratings
    try {
      await insertFinishedGame(
        snapshot,
        game.toPgn(),
        snapshot.rated
          ? (tx) =>
              getRatingService().applyGameResult(
                tx,
                gameId,
                snapshot.white.id,
                snapshot.black.id,
                snapshot.timeControl,
                result,
              )
          : undefined,
      );
    } catch (error) {
      // Let the lock run out: the orphan scan then finds the game and tries
      // again (saveIfFinished), until its hot state expires
      logger.error({ gameId, err: error }, "Failed to persist finished game");
      if (!retry) await this.registry.save(game);
      this.releaseGame(gameId);
      return;
    }

    const durationSec = (Date.now() - Date.parse(snapshot.startedAt)) / 1000;
    trackGameFinished(result.result, result.reason, getBucket(snapshot.timeControl), durationSec);
    logger.info({ gameId, result }, "Game ended");

    await this.cleanupGame(snapshot);
  }

  private releaseGame(gameId: string): void {
    this.ownership.stopRenewal(gameId);
    this.registry.evict(gameId);
    this.gameClocks.delete(gameId);
  }

  private async cleanupGame(snapshot: GameSnapshot): Promise<void> {
    const gameId = snapshot.id;
    this.releaseGame(gameId);
    await this.ownership.release(gameId);
    await this.pubsub.unsubscribeFromCommands(gameId);
    await this.pubsub.unsubscribeFromGameEvents(gameId);
    await this.deps.redis.del(
      RedisKeys.gameState(gameId),
      RedisKeys.gameClock(gameId),
      RedisKeys.gamePlayers(gameId),
      RedisKeys.presence(snapshot.white.id, gameId),
      RedisKeys.presence(snapshot.black.id, gameId),
    );
  }

  // ============ Clock helpers ============

  /** In-memory clock, rehydrated from Redis after a takeover. */
  private async getClock(gameId: string): Promise<Clock | null> {
    const cached = this.gameClocks.get(gameId);
    if (cached) return cached;

    const persisted = await this.registry.loadClock(gameId);
    if (!persisted) return null;

    const elapsedNs = BigInt(Math.max(0, Date.now() - persisted.atEpochMs)) * 1_000_000n;
    const clock = Clock.fromSnapshot({
      whiteMs: persisted.whiteMs,
      blackMs: persisted.blackMs,
      turn: persisted.turn,
      lastSwitchAt: (process.hrtime.bigint() - elapsedNs).toString(),
      initialMs: persisted.initialMs,
      incrementMs: persisted.incrementMs,
      started: true,
    });
    this.gameClocks.set(gameId, clock);
    return clock;
  }

  private persistClock(clock: Clock): PersistedClock {
    const raw = clock.getRawState();
    return {
      whiteMs: clock.remaining("w"),
      blackMs: clock.remaining("b"),
      turn: raw.turn,
      atEpochMs: Date.now(),
      initialMs: raw.initialMs,
      incrementMs: raw.incrementMs,
    };
  }

  /** Timeout set scores are wall-clock epoch ms (what the worker compares against). */
  private async scheduleFlag(gameId: string, clock: Clock): Promise<void> {
    const deadlineMs = Date.now() + clock.remaining(clock.getTurn());
    await getTimeoutWorker().schedule(gameId, deadlineMs);
  }

  private async currentClocks(gameId: string, snapshot: GameSnapshot): Promise<{ whiteMs: number; blackMs: number }> {
    const clock = this.gameClocks.get(gameId);
    if (clock) return { whiteMs: clock.remaining("w"), blackMs: clock.remaining("b") };

    // Non-owner instance: derive from the persisted clock
    const persisted = await this.registry.loadClock(gameId);
    if (!persisted) {
      return { whiteMs: snapshot.timeControl.initialMs, blackMs: snapshot.timeControl.initialMs };
    }
    const elapsed = Math.max(0, Date.now() - persisted.atEpochMs);
    return {
      whiteMs: persisted.turn === "w" ? Math.max(0, persisted.whiteMs - elapsed) : persisted.whiteMs,
      blackMs: persisted.turn === "b" ? Math.max(0, persisted.blackMs - elapsed) : persisted.blackMs,
    };
  }

  // ============ Broadcasting ============

  private async broadcastGameMove(gameId: string, result: AppliedMove, clock: Clock | null): Promise<void> {
    const message: ServerGameMoveMessage = {
      type: "game.move",
      gameId,
      ply: result.ply,
      uci: result.uci,
      san: result.san,
      clocks: clock
        ? { whiteMs: clock.remaining("w"), blackMs: clock.remaining("b") }
        : { whiteMs: 0, blackMs: 0 },
    };
    await this.broadcastToGame(gameId, message);
  }

  /** Fan out to every instance that holds a socket in this game */
  private async broadcastToGame(gameId: string, message: ServerMessage & { type: string }): Promise<void> {
    await this.pubsub.publishGameEvent(gameId, {
      type: message.type as "game.move" | "game.end" | "game.draw.offered" | "game.state" | "opponent.status",
      gameId,
      payload: message,
    });
  }

  // ============ Hot state helpers ============

  async saveHotState(gameId: string): Promise<void> {
    const game = await this.registry.get(gameId);
    if (game) await this.registry.save(game);
  }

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
  handlePlayerDisconnected: (userId: string, gameId: string) =>
    getGameService().handlePlayerDisconnected(userId, gameId),
  handleMove: (userId: string, gameId: string, move: string, ply: number) =>
    getGameService().handleMove(userId, gameId, move, ply),
  handleResign: (userId: string, gameId: string) => getGameService().handleResign(userId, gameId),
  handleDrawOffer: (userId: string, gameId: string) => getGameService().handleDrawOffer(userId, gameId),
  handleDrawAccept: (userId: string, gameId: string) => getGameService().handleDrawAccept(userId, gameId),
  handleDrawDecline: (userId: string, gameId: string) => getGameService().handleDrawDecline(userId, gameId),
  handleTimeout: (gameId: string) => getGameService().handleTimeout(gameId),
  handleAbandonment: (gameId: string, userId: string) => getGameService().handleAbandonment(gameId, userId),
  saveHotState: (gameId: string) => getGameService().saveHotState(gameId),
  loadHotState: (gameId: string) => getGameService().loadHotState(gameId),
};
