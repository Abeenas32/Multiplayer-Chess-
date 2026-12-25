/**
 * Who has the site open. `online:{userId}` holds the instance with their socket
 * and expires by itself if that instance dies.
 */
import type { Redis } from "ioredis";
import { listFriendships } from "../db/repos/friendRepo.js";
import { createLogger } from "../lib/logger.js";
import { RedisKeys } from "../redis/keys.js";
import { getPubSub } from "../redis/pubsub.js";
import { runScript } from "../redis/scripts.js";
import type { ServerFriendsChangedMessage } from "../ws/protocol.js";

const logger = createLogger();

const TTL_SECONDS = 60;
export const ONLINE_REFRESH_MS = 20_000;
/** A page refresh drops the socket for a moment; friends needn't see that. */
const OFFLINE_NOTICE_MS = 5_000;

export class OnlineService {
  constructor(
    private readonly redis: Redis,
    private readonly instanceId: string,
  ) {}

  async connected(userId: string): Promise<void> {
    const before = await this.redis.set(RedisKeys.online(userId), this.instanceId, "EX", TTL_SECONDS, "GET");
    if (before === null) await this.tellFriends(userId);
  }

  async disconnected(userId: string): Promise<void> {
    // Only our own mark: they may already be connected to another instance
    const removed = await runScript<number>(
      this.redis,
      "releaseOwnership",
      [RedisKeys.online(userId)],
      [this.instanceId],
    );
    if (removed === 0) return;
    setTimeout(() => {
      this.isOnline(userId)
        .then((online) => (online ? undefined : this.tellFriends(userId)))
        .catch((error: unknown) => logger.warn({ userId, err: error }, "Failed to announce offline"));
    }, OFFLINE_NOTICE_MS).unref();
  }

  async refresh(userIds: string[]): Promise<void> {
    if (userIds.length === 0) return;
    const pipeline = this.redis.pipeline();
    for (const id of userIds) pipeline.set(RedisKeys.online(id), this.instanceId, "EX", TTL_SECONDS);
    await pipeline.exec();
  }

  async isOnline(userId: string): Promise<boolean> {
    return (await this.redis.exists(RedisKeys.online(userId))) === 1;
  }

  async whoIsOnline(userIds: string[]): Promise<Set<string>> {
    if (userIds.length === 0) return new Set();
    const marks = await this.redis.mget(userIds.map(RedisKeys.online));
    return new Set(userIds.filter((_, index) => marks[index] !== null));
  }

  private async tellFriends(userId: string): Promise<void> {
    const message: ServerFriendsChangedMessage = { type: "friends.changed" };
    const friends = (await listFriendships(userId)).filter((row) => row.accepted);
    await Promise.all(friends.map(({ id }) => getPubSub().publishToUser(id, message)));
  }
}
