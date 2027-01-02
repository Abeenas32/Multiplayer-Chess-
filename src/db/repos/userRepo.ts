import { getDb } from "../client.js";
import { users } from "../schema.js";
import { eq, sql } from "drizzle-orm";
import type { NewUser, User } from "../schema.js";

export async function createUser(input: NewUser): Promise<User> {
  const db = getDb();
  const [user] = await db.insert(users).values(input).onConflictDoNothing({ target: users.username }).returning();
  // Looking first isn't enough: someone else can take the name in between
  if (!user) throw new Error("username_taken");
  return user;
}

export async function getUserById(id: string): Promise<User | null> {
  const db = getDb();
  const [user] = await db.select().from(users).where(eq(users.id, id)).limit(1);
  return user ?? null;
}

export async function getUserByUsername(username: string): Promise<User | null> {
  const db = getDb();
  const [user] = await db.select().from(users).where(eq(users.username, username)).limit(1);
  return user ?? null;
}

/** Finds "Sam" from "sam", as phones capitalise. An exact match wins; an unclear one finds nobody. */
export async function findUserByName(username: string): Promise<User | null> {
  const found = await getDb()
    .select()
    .from(users)
    .where(eq(sql`lower(${users.username})`, username.toLowerCase()))
    .limit(5);
  return found.find((user) => user.username === username) ?? (found.length === 1 ? found[0]! : null);
}

export async function updateUserPasswordHash(id: string, passwordHash: string): Promise<void> {
  const db = getDb();
  await db.update(users).set({ passwordHash }).where(eq(users.id, id));
}