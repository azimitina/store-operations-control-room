import { drizzle } from "drizzle-orm/node-postgres";

// The caller chooses the database: the real one in server.ts, a separate one in tests
export function createDb(url: string) {
  return drizzle(url);
}

export type Db = ReturnType<typeof createDb>;