import { drizzle } from "drizzle-orm/node-postgres";

// What a program may do in the database. The rights are in migrations/0004_database_roles.sql
export type DbRole = "storeops_api" | "storeops_agent";

// The caller chooses the database: the real one in server.ts, a separate one in tests.
// With a role, every connection gets only the rights of that role. Without one, it's the owner
export function createDb(url: string, role?: DbRole) {
  return drizzle({ connection: { connectionString: url, options: role && `-c role=${role}` } });
}

export type Db = ReturnType<typeof createDb>;

// What db.transaction hands to its callback. A function that takes a Tx can only run inside one
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
