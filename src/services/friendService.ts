import {
  acceptFriend,
  listFriendships,
  removeFriend,
  requestFriend,
} from "../db/repos/friendRepo.js";
import { findUserByName, getUserById } from "../db/repos/userRepo.js";
import type { User } from "../db/schema.js";
import { AppError } from "../lib/errors.js";
import { getPubSub } from "../redis/pubsub.js";
import type { ServerFriendsChangedMessage } from "../ws/protocol.js";
import type { OnlineService } from "./onlineService.js";

interface Person {
  id: string;
  username: string;
}

export interface FriendLists {
  friends: (Person & { online: boolean })[];
  incoming: Person[];
  outgoing: Person[];
}

type Notice = ServerFriendsChangedMessage["notice"];

export class FriendService {
  constructor(private readonly online: OnlineService) {}

  async list(userId: string): Promise<FriendLists> {
    const rows = await listFriendships(userId);
    const friends = rows.filter((row) => row.accepted);
    const online = await this.online.whoIsOnline(friends.map(({ id }) => id));
    const waiting = rows.filter((row) => !row.accepted);
    const person = ({ id, username }: Person): Person => ({ id, username });
    return {
      friends: friends.map((row) => ({ ...person(row), online: online.has(row.id) })),
      incoming: waiting.filter((row) => row.requestedBy !== userId).map(person),
      outgoing: waiting.filter((row) => row.requestedBy === userId).map(person),
    };
  }

  async request(userId: string, target: { username?: string; userId?: string }): Promise<"requested" | "friends"> {
    const me = await this.member(userId);
    const other = target.userId
      ? await getUserById(target.userId)
      : await findUserByName(target.username ?? "");
    if (!other) throw new AppError(404, "user_not_found", "No player has that username.");
    if (other.id === userId) throw new AppError(400, "own_account", "That's you.");
    if (other.passwordHash === null) {
      throw new AppError(400, "guest_target", "Guests can't have friends. They need to create an account first.");
    }
    const status = await requestFriend(userId, other.id);
    await this.notify(userId);
    await this.notify(other.id, {
      kind: status === "friends" ? "accepted" : "request",
      username: me.username,
    });
    return status;
  }

  async accept(userId: string, from: string): Promise<void> {
    const me = await this.member(userId);
    if (!(await acceptFriend(userId, from))) {
      throw new AppError(404, "request_not_found", "That request is no longer open.");
    }
    await this.notify(userId);
    await this.notify(from, { kind: "accepted", username: me.username });
  }

  async remove(userId: string, other: string): Promise<void> {
    if (!(await removeFriend(userId, other))) return;
    await Promise.all([this.notify(userId), this.notify(other)]);
  }

  private async member(userId: string): Promise<User> {
    const user = await getUserById(userId);
    if (!user) throw new AppError(401, "unauthorized", "Sign in again.");
    if (user.passwordHash === null) {
      throw new AppError(403, "guest_account", "Create an account to add friends.");
    }
    return user;
  }

  private notify(userId: string, notice?: Notice): Promise<void> {
    const message: ServerFriendsChangedMessage = { type: "friends.changed", ...(notice && { notice }) };
    return getPubSub().publishToUser(userId, message);
  }
}
