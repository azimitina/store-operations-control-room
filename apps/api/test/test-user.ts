import { type Db, hashToken, newToken, users } from "@storeops/db";

// Saves a person with this role, and returns the header that proves who they are
export async function signIn(db: Db, role: (typeof users.$inferSelect)["role"]) {
  const token = newToken();
  const [user] = await db.insert(users).values({ name: `Test ${role}`, role, tokenHash: hashToken(token) }).returning();
  if (!user) throw new Error("The user was not saved");
  return { id: user.id, headers: { authorization: `Bearer ${token}` } };
}
