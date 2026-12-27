import { drizzle } from "drizzle-orm/node-postgres";

// The caller chooses the database: the real one in server.ts, a separate one in tests
export function createDb(url: string) {
  return drizzle(url);
}

export type Db = ReturnType<typeof createDb>;

// What db.transaction hands to its callback. A function that takes a Tx can only run inside one
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];