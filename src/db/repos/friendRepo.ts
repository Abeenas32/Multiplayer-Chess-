import { and, eq, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { getDb } from "../client.js";
import { friendships, users } from "../schema.js";

export interface FriendRow {
  id: string;
  username: string;
  requestedBy: string;
  accepted: boolean;
}

/** One row per pair, whichever of the two asked. */
const pair = (one: string, other: string): { userA: string; userB: string } =>
  one < other ? { userA: one, userB: other } : { userA: other, userB: one };

const isPair = (one: string, other: string) => {
  const { userA, userB } = pair(one, other);
  return and(eq(friendships.userA, userA), eq(friendships.userB, userB));
};

/**
 * Ask to be friends. If the other person already asked, this accepts, in the
 * same statement, so two requests that cross still end in a friendship.
 */
export async function requestFriend(from: string, to: string): Promise<"requested" | "friends"> {
  const db = getDb();
  const [row] = await db
    .insert(friendships)
    .values({ ...pair(from, to), requestedBy: from })
    .onConflictDoUpdate({
      target: [friendships.userA, friendships.userB],
      set: { acceptedAt: sql`now()` },
      setWhere: and(isNull(friendships.acceptedAt), ne(friendships.requestedBy, from)),
    })
    .returning();
  if (row) return row.acceptedAt ? "friends" : "requested";
  return (await areFriends(from, to)) ? "friends" : "requested";
}

/** True if there was a request from `from` waiting for `userId`. */
export async function acceptFriend(userId: string, from: string): Promise<boolean> {
  const rows = await getDb()
    .update(friendships)
    .set({ acceptedAt: new Date() })
    .where(and(isPair(userId, from), eq(friendships.requestedBy, from), isNull(friendships.acceptedAt)))
    .returning();
  return rows.length > 0;
}

/** Declines, cancels or unfriends: in every case the pair's row goes. */
export async function removeFriend(userId: string, other: string): Promise<boolean> {
  const rows = await getDb().delete(friendships).where(isPair(userId, other)).returning();
  return rows.length > 0;
}

export async function areFriends(one: string, other: string): Promise<boolean> {
  const rows = await getDb()
    .select({ userA: friendships.userA })
    .from(friendships)
    .where(and(isPair(one, other), isNotNull(friendships.acceptedAt)));
  return rows.length > 0;
}

/** Friends and waiting requests, both ways. */
export async function listFriendships(userId: string): Promise<FriendRow[]> {
  const rows = await getDb()
    .select({
      id: users.id,
      username: users.username,
      requestedBy: friendships.requestedBy,
      acceptedAt: friendships.acceptedAt,
    })
    .from(friendships)
    .innerJoin(
      users,
      or(
        and(eq(friendships.userA, userId), eq(users.id, friendships.userB)),
        and(eq(friendships.userB, userId), eq(users.id, friendships.userA)),
      ),
    )
    .where(or(eq(friendships.userA, userId), eq(friendships.userB, userId)))
    .orderBy(users.username);
  return rows.map(({ acceptedAt, ...row }) => ({ ...row, accepted: acceptedAt !== null }));
}
