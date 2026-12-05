import { getDb } from "../client.js";
import { users } from "../schema.js";
import { eq } from "drizzle-orm";
import type { NewUser, User } from "../schema.js";

export async function createUser(input: NewUser): Promise<User> {
  const db = getDb();
  const [user] = await db.insert(users).values(input).returning();
  if (!user) throw new Error("Failed to create user");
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

export async function updateUserPasswordHash(id: string, passwordHash: string): Promise<void> {
  const db = getDb();
  await db.update(users).set({ passwordHash }).where(eq(users.id, id));
}