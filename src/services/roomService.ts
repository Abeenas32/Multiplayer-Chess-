/**
 * Private rooms: a code two people use to start one unrated game.
 *
 * `room:{code}:claim` is set once with NX and decides who gets the seat, or that
 * the host cancelled, so two people joining together can't both start a game.
 */
import { randomInt } from "node:crypto";
import type { Redis } from "ioredis";
import { v4 as uuidv4 } from "uuid";
import { areFriends } from "../db/repos/friendRepo.js";
import { getRating } from "../db/repos/ratingRepo.js";
import { getUserById } from "../db/repos/userRepo.js";
import { AppError } from "../lib/errors.js";
import { RedisKeys, type TimeControlBucket } from "../redis/keys.js";
import { getPubSub } from "../redis/pubsub.js";
import type { ServerRoomDeclinedMessage, ServerRoomInviteMessage } from "../ws/protocol.js";
import { getGameService } from "./gameService.js";
import { getMatchmakingService, TIME_CONTROLS } from "./matchmakingService.js";
import type { OnlineService } from "./onlineService.js";

const ROOM_TTL_SECONDS = 30 * 60;
const CANCELLED = "cancelled";
/** No 0/O, 1/I/L: people read these out loud. */
const ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

interface Room {
  code: string;
  host: { id: string; username: string };
  timeControl: TimeControlBucket;
  invitedId?: string;
  gameId?: string;
}

export interface RoomView {
  code: string;
  host: { id: string; username: string };
  timeControl: TimeControlBucket;
  hostOnline: boolean;
  /** Set for the two players once the game has started. */
  gameId: string | null;
}

/** Starting another game would leave the opponent waiting on your clock. */
const finishFirst = (): AppError => new AppError(409, "in_game", "Finish the game you're playing first.");
const closed = (): AppError => new AppError(404, "room_not_found", "This room is closed.");

export class RoomService {
  constructor(
    private readonly redis: Redis,
    private readonly online: OnlineService,
  ) {}

  async create(hostId: string, timeControl: TimeControlBucket, friendId?: string): Promise<RoomView> {
    const host = await this.player(hostId);
    if (await getGameService().isPlaying(hostId)) throw finishFirst();
    if (friendId) {
      if (!(await areFriends(hostId, friendId))) {
        throw new AppError(403, "not_friends", "You can only invite friends.");
      }
      if (!(await this.online.isOnline(friendId))) {
        throw new AppError(409, "friend_offline", "Your friend just went offline.");
      }
    }
    await getMatchmakingService().leaveQueue(hostId);
    await this.closeRoomOf(hostId);

    const room: Room = {
      code: Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join(""),
      host,
      timeControl,
      ...(friendId && { invitedId: friendId }),
    };
    const created = await this.redis.set(
      RedisKeys.room(room.code), JSON.stringify(room), "EX", ROOM_TTL_SECONDS, "NX",
    );
    if (!created) throw new AppError(503, "try_again", "Couldn't make a room. Try again.");
    await this.redis.set(RedisKeys.roomOf(hostId), room.code, "EX", ROOM_TTL_SECONDS);

    if (friendId) {
      const invite: ServerRoomInviteMessage = { type: "room.invite", code: room.code, from: host, timeControl };
      await getPubSub().publishToUser(friendId, invite);
    }
    return this.view(room, hostId);
  }

  async get(code: string, userId: string): Promise<RoomView> {
    return this.view(await this.load(code), userId);
  }

  async join(code: string, userId: string): Promise<string> {
    const room = await this.load(code);
    if (room.host.id === userId) throw new AppError(400, "own_room", "This is your own room.");
    const taken = await this.redis.get(RedisKeys.roomClaim(code));
    if (!taken && !(await this.online.isOnline(room.host.id))) {
      // Their clock would run while they aren't looking
      throw new AppError(409, "host_away", `${room.host.username} isn't here right now.`);
    }
    if (!taken) {
      const games = getGameService();
      if (await games.isPlaying(userId)) throw finishFirst();
      if (await games.isPlaying(room.host.id)) {
        throw new AppError(409, "host_in_game", `${room.host.username} is in another game. Try again when it ends.`);
      }
    }
    const guest = await this.player(userId);
    const claimed = await this.redis.set(RedisKeys.roomClaim(code), userId, "EX", ROOM_TTL_SECONDS, "NX");
    if (!claimed) {
      const { gameId } = await this.load(code);
      const holder = await this.redis.get(RedisKeys.roomClaim(code));
      if (holder === userId && gameId) return gameId; // our first answer got lost
      throw new AppError(409, "room_full", "Someone else already joined this room.");
    }

    const gameId = uuidv4();
    const [white, black] = randomInt(2) === 0 ? [room.host, guest] : [guest, room.host];
    const timeControl = TIME_CONTROLS[room.timeControl];
    try {
      await Promise.all([getMatchmakingService().leaveQueue(userId), this.closeRoomOf(userId)]);
      await getGameService().createGame(gameId, white, black, timeControl, false);
    } catch (error) {
      await this.redis.del(RedisKeys.roomClaim(code));
      throw error;
    }
    await this.redis.set(RedisKeys.room(code), JSON.stringify({ ...room, gameId }), "EX", ROOM_TTL_SECONDS);

    const rating = async (id: string): Promise<number> => (await getRating(id, room.timeControl))?.rating ?? 1500;
    await getMatchmakingService().notifyMatched({
      gameId,
      timeControl,
      whiteId: white.id,
      whiteUsername: white.username,
      whiteRating: await rating(white.id),
      blackId: black.id,
      blackUsername: black.username,
      blackRating: await rating(black.id),
    });
    return gameId;
  }

  async cancel(code: string, userId: string): Promise<void> {
    const room = await this.load(code);
    if (room.host.id !== userId) throw new AppError(403, "not_host", "Only the host can close this room.");
    await this.close(code);
  }

  /** The invited friend says no. */
  async decline(code: string, userId: string): Promise<void> {
    const room = await this.load(code);
    if (room.invitedId !== userId) throw new AppError(403, "not_invited", "This invite isn't yours.");
    if (!(await this.close(code))) return;
    const message: ServerRoomDeclinedMessage = {
      type: "room.declined",
      code,
      username: (await this.player(userId)).username,
    };
    await getPubSub().publishToUser(room.host.id, message);
  }

  /** Starting to play elsewhere closes your open room, so it can't pull you out of that game. */
  async closeRoomOf(userId: string): Promise<void> {
    const code = await this.redis.getdel(RedisKeys.roomOf(userId));
    if (code) await this.close(code);
  }

  /** False if a game already started. */
  private async close(code: string): Promise<boolean> {
    const free = await this.redis.set(RedisKeys.roomClaim(code), CANCELLED, "EX", ROOM_TTL_SECONDS, "NX");
    if (free) await this.redis.del(RedisKeys.room(code));
    return free !== null;
  }

  private async load(code: string): Promise<Room> {
    const saved = await this.redis.get(RedisKeys.room(code));
    if (!saved) throw closed();
    return JSON.parse(saved) as Room;
  }

  private async view(room: Room, viewer: string): Promise<RoomView> {
    const { code, host, timeControl, gameId } = room;
    if (gameId && viewer !== host.id && (await this.redis.get(RedisKeys.roomClaim(code))) !== viewer) {
      throw new AppError(409, "room_full", "Someone else already joined this room.");
    }
    return { code, host, timeControl, gameId: gameId ?? null, hostOnline: await this.online.isOnline(host.id) };
  }

  private async player(id: string): Promise<{ id: string; username: string }> {
    const user = await getUserById(id);
    if (!user) throw new AppError(401, "unauthorized", "Sign in again.");
    return { id: user.id, username: user.username };
  }
}

let instance: RoomService | null = null;

export function createRoomService(redis: Redis, online: OnlineService): RoomService {
  instance = new RoomService(redis, online);
  return instance;
}

export function getRoomService(): RoomService {
  if (!instance) throw new Error("RoomService not initialized");
  return instance;
}
