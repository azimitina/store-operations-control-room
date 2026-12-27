import { type Db, hashToken, users } from "@storeops/db";
import { eq } from "drizzle-orm";

export type User = Pick<typeof users.$inferSelect, "id" | "name" | "role">;

// Every request brings a token in its Authorization header: "Bearer <token>"
export async function findUser(db: Db, header: string | undefined): Promise<User | undefined> {
  if (!header?.startsWith("Bearer ")) return undefined;
  const token = header.slice("Bearer ".length);

  const [user] = await db
    .select({ id: users.id, name: users.name, role: users.role })
    .from(users)
    .where(eq(users.tokenHash, hashToken(token)));
  return user;
}
