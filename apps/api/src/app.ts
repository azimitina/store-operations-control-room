import { type Db, problems, stores } from "@storeops/db";
import { desc, eq } from "drizzle-orm";
import Fastify from "fastify";

// Builds the API but doesn't start it, so tests can use it without opening a port
export function buildApp(db: Db) {
  const app = Fastify({ logger: true });

  app.get("/health", async () => {
    return { status: "ok" };
  });

  // Every open problem, newest first
  app.get("/problems", async () => {
    return db
      .select({
        id: problems.id,
        type: problems.type,
        storeCode: stores.code,
        storeName: stores.name,
        details: problems.details,
        createdAt: problems.createdAt,
      })
      .from(problems)
      .leftJoin(stores, eq(problems.storeId, stores.id))
      .where(eq(problems.status, "open"))
      .orderBy(desc(problems.createdAt));
  });

  return app;
}