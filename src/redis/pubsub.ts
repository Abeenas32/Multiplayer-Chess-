/**
 * Redis Pub/Sub for cross-instance game command routing and event broadcasting.
 *
 * Channels:
 * - game:cmd:{gameId}           → Commands routed to owner instance (single consumer)
 * - game:events:{gameId}        → Game events broadcast to ALL instances (for WS delivery)
 * - game:control                → Control messages (recovery, shutdown notifications)
 * - game:cmd:{gameId}:reply:{commandId} → Command responses (single consumer, ephemeral)
 */
import { Redis } from "ioredis";
import { createLogger } from "../lib/logger.js";
import { RedisKeys } from "./keys.js";

const logger = createLogger({ level: "info" });

export interface PubSubDeps {
  redis: Redis;
  redisUrl: string;
  instanceId: string;
}

export interface GameCommand {
  type: "move" | "resign" | "draw.offer" | "draw.accept" | "draw.decline" | "timeout" | "abandonment" | "join";
  gameId: string;
  userId: string;
  payload: unknown;
  commandId: string; // For idempotency
}

export interface GameEvent {
  type: "game.move" | "game.end" | "game.draw.offered" | "game.state" | "opponent.status";
  gameId: string;
  payload: unknown;
}

export interface ControlMessage {
  type: "instance.shutdown" | "ownership.recover";
  instanceId: string;
  gameIds?: string[];
}

export interface CommandReply {
  commandId: string;
  success: boolean;
  result?: unknown;
  error?: string;
}

type GameEventHandler = (gameId: string, event: GameEvent) => Promise<void>;
type CommandHandler = (command: GameCommand) => Promise<void>;
type ControlHandler = (msg: ControlMessage) => Promise<void>;
type ReplyHandler = (reply: CommandReply) => Promise<void>;

export class PubSub {
  private readonly redis: Redis;
  private readonly instanceId: string;
  private readonly publisher: Redis;
  private readonly subscriber: Redis;

  private readonly eventHandlers: GameEventHandler[] = [];
  private readonly commandHandlers: CommandHandler[] = [];
  private readonly controlHandlers: ControlHandler[] = [];
  private readonly replyHandlers: ReplyHandler[] = [];

  private subscribedGameEvents = new Set<string>();
  private subscribedGameCommands = new Set<string>();
  private subscribedReplies = new Set<string>();
  private controlSubscribed = false;
  private shuttingDown = false;

  constructor(deps: PubSubDeps) {
    this.redis = deps.redis;
    this.instanceId = deps.instanceId;

    // Create separate connections for pub/sub (ioredis requirement)
    this.publisher = this.redis;
    this.subscriber = new Redis(deps.redisUrl, {
      ...this.redis.options,
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
    });

    this.setupSubscriber();
  }

  private setupSubscriber(): void {
    this.subscriber.on("message", (channel: string, message: string) => {
      this.handleMessage(channel, message);
    });

    this.subscriber.on("error", (err) => {
      logger.error({ err, instanceId: this.instanceId }, "PubSub subscriber error");
    });

    this.subscriber.on("ready", () => {
      logger.debug({ instanceId: this.instanceId }, "PubSub subscriber ready");
      // Resubscribe to previously subscribed channels
      for (const gameId of this.subscribedGameEvents) {
        void this.subscriber.subscribe(RedisKeys.gameEvents(gameId));
      }
      for (const gameId of this.subscribedGameCommands) {
        void this.subscriber.subscribe(RedisKeys.gameCmd(gameId));
      }
      for (const replyChannel of this.subscribedReplies) {
        void this.subscriber.subscribe(replyChannel);
      }
      if (this.controlSubscribed) {
        void this.subscriber.subscribe(RedisKeys.gameControl());
      }
    });
  }

  private handleMessage(channel: string, rawMessage: string): void {
    try {
      const message = JSON.parse(rawMessage) as Record<string, unknown>;

      // Game events channel: game:events:{gameId}
      if (channel.startsWith("game:events:")) {
        const gameId = channel.replace("game:events:", "");
        for (const handler of this.eventHandlers) {
          handler(gameId, message as unknown as GameEvent).catch((err) => {
            logger.error({ err, gameId }, "Game event handler error");
          });
        }
        return;
      }

      // Game commands channel: game:cmd:{gameId}
      if (channel.startsWith("game:cmd:") && !channel.includes(":reply:")) {
        const gameId = channel.replace("game:cmd:", "");
        for (const handler of this.commandHandlers) {
          handler(message as unknown as GameCommand).catch((err) => {
            logger.error({ err, gameId }, "Game command handler error");
          });
        }
        return;
      }

      // Control channel: game:control
      if (channel === RedisKeys.gameControl()) {
        for (const handler of this.controlHandlers) {
          handler(message as unknown as ControlMessage).catch((err) => {
            logger.error({ err }, "Control message handler error");
          });
        }
        return;
      }

      // Command reply channel: game:cmd:{gameId}:reply:{commandId}
      if (channel.startsWith("game:cmd:") && channel.includes(":reply:")) {
        for (const handler of this.replyHandlers) {
          handler(message as unknown as CommandReply).catch((err) => {
            logger.error({ err }, "Command reply handler error");
          });
        }
        return;
      }
    } catch (err) {
      logger.error({ err, channel, rawMessage }, "Failed to parse pub/sub message");
    }
  }

  // ============ Event Broadcasting (all instances) ============

  /** Subscribe to game events for a specific game */
  async subscribeToGameEvents(gameId: string): Promise<void> {
    if (this.subscribedGameEvents.has(gameId)) return;
    await this.subscriber.subscribe(RedisKeys.gameEvents(gameId));
    this.subscribedGameEvents.add(gameId);
    logger.debug({ gameId, instanceId: this.instanceId }, "Subscribed to game events");
  }

  /** Unsubscribe from game events */
  async unsubscribeFromGameEvents(gameId: string): Promise<void> {
    if (!this.subscribedGameEvents.has(gameId)) return;
    await this.subscriber.unsubscribe(RedisKeys.gameEvents(gameId));
    this.subscribedGameEvents.delete(gameId);
    logger.debug({ gameId, instanceId: this.instanceId }, "Unsubscribed from game events");
  }

  /** Publish a game event to all instances */
  async publishGameEvent(gameId: string, event: GameEvent): Promise<void> {
    const channel = RedisKeys.gameEvents(gameId);
    await this.publisher.publish(channel, JSON.stringify(event));
  }

  /** Register handler for incoming game events */
  onGameEvent(handler: GameEventHandler): void {
    this.eventHandlers.push(handler);
  }

  // ============ Command Routing (owner instance only) ============

  /** Subscribe to commands for a game (owner instance calls this) */
  async subscribeToCommands(gameId: string): Promise<void> {
    if (this.subscribedGameCommands.has(gameId)) return;
    await this.subscriber.subscribe(RedisKeys.gameCmd(gameId));
    this.subscribedGameCommands.add(gameId);
    logger.debug({ gameId, instanceId: this.instanceId }, "Subscribed to game commands");
  }

  /** Unsubscribe from game commands */
  async unsubscribeFromCommands(gameId: string): Promise<void> {
    if (!this.subscribedGameCommands.has(gameId)) return;
    await this.subscriber.unsubscribe(RedisKeys.gameCmd(gameId));
    this.subscribedGameCommands.delete(gameId);
    logger.debug({ gameId, instanceId: this.instanceId }, "Unsubscribed from game commands");
  }

  /** Publish a command to the owner instance */
  async publishCommand(gameId: string, command: GameCommand): Promise<void> {
    const channel = RedisKeys.gameCmd(gameId);
    await this.publisher.publish(channel, JSON.stringify(command));
  }

  /** Register handler for incoming commands (owner instance) */
  onCommand(handler: CommandHandler): void {
    this.commandHandlers.push(handler);
  }

  // ============ Command Replies (requester instance) ============

  /** Subscribe to command replies for a specific game and command */
  async subscribeToReply(gameId: string, commandId: string): Promise<void> {
    const channel = RedisKeys.gameCmdReply(gameId, commandId);
    if (this.subscribedReplies.has(channel)) return;
    await this.subscriber.subscribe(channel);
    this.subscribedReplies.add(channel);
    logger.debug({ gameId, commandId, instanceId: this.instanceId }, "Subscribed to command reply");
  }

  /** Unsubscribe from command replies */
  async unsubscribeFromReply(gameId: string, commandId: string): Promise<void> {
    const channel = RedisKeys.gameCmdReply(gameId, commandId);
    if (!this.subscribedReplies.has(channel)) return;
    await this.subscriber.unsubscribe(channel);
    this.subscribedReplies.delete(channel);
    logger.debug({ gameId, commandId, instanceId: this.instanceId }, "Unsubscribed from command reply");
  }

  /** Publish a command reply to the requester instance */
  async publishReply(gameId: string, reply: CommandReply): Promise<void> {
    const channel = RedisKeys.gameCmdReply(gameId, reply.commandId);
    await this.publisher.publish(channel, JSON.stringify(reply));
  }

  /** Register handler for incoming command replies */
  onReply(handler: ReplyHandler): void {
    this.replyHandlers.push(handler);
  }

  // ============ Control Channel ============

  /** Subscribe to control channel */
  async subscribeToControl(): Promise<void> {
    if (this.controlSubscribed) return;
    await this.subscriber.subscribe(RedisKeys.gameControl());
    this.controlSubscribed = true;
    logger.debug({ instanceId: this.instanceId }, "Subscribed to control channel");
  }

  /** Publish control message */
  async publishControl(message: ControlMessage): Promise<void> {
    await this.publisher.publish(RedisKeys.gameControl(), JSON.stringify(message));
  }

  /** Register handler for control messages */
  onControl(handler: ControlHandler): void {
    this.controlHandlers.push(handler);
  }

  // ============ Instance Lifecycle ============

  /** Notify other instances this instance is shutting down */
  async notifyShutdown(gameIds: string[] = []): Promise<void> {
    if (this.shuttingDown) return;
    this.shuttingDown = true;
    await this.publishControl({
      type: "instance.shutdown",
      instanceId: this.instanceId,
      gameIds,
    });
  }

  /** Request ownership recovery for games */
  async requestRecovery(gameIds: string[]): Promise<void> {
    await this.publishControl({
      type: "ownership.recover",
      instanceId: this.instanceId,
      gameIds,
    });
  }

  /** Shutdown pub/sub connections */
  async shutdown(): Promise<void> {
    this.shuttingDown = true;

    // Unsubscribe from all channels
    for (const gameId of this.subscribedGameEvents) {
      await this.subscriber.unsubscribe(RedisKeys.gameEvents(gameId)).catch(() => {});
    }
    for (const gameId of this.subscribedGameCommands) {
      await this.subscriber.unsubscribe(RedisKeys.gameCmd(gameId)).catch(() => {});
    }
    for (const channel of this.subscribedReplies) {
      await this.subscriber.unsubscribe(channel).catch(() => {});
    }
    if (this.controlSubscribed) {
      await this.subscriber.unsubscribe(RedisKeys.gameControl()).catch(() => {});
    }

    // Close subscriber connection (publisher is shared with main redis)
    await this.subscriber.quit();
    logger.info({ instanceId: this.instanceId }, "PubSub shutdown complete");
  }

  getInstanceId(): string {
    return this.instanceId;
  }
}

// Singleton instance
let pubSubInstance: PubSub | null = null;

export function createPubSub(deps: PubSubDeps): PubSub {
  if (!pubSubInstance) {
    pubSubInstance = new PubSub(deps);
  }
  return pubSubInstance;
}

export function getPubSub(): PubSub {
  if (!pubSubInstance) {
    throw new Error("PubSub not initialized");
  }
  return pubSubInstance;
}