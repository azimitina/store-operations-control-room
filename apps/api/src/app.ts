import { type Db, problems, proposals, stores } from "@storeops/db";
import { asc, desc, eq } from "drizzle-orm";
import Fastify from "fastify";
import { z } from "zod";
import { rejectProposal } from "./decide.js";

const idParams = z.object({ id: z.uuid() });

// Builds the API but doesn't start it, so tests can use it without opening a port
export function buildApp(db: Db, { logger = true } = {}) {
  const app = Fastify({ logger });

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

  // Every proposal still waiting for a person, oldest first
  app.get("/proposals", async () => {
    return db
      .select()
      .from(proposals)
      .where(eq(proposals.status, "proposed"))
      .orderBy(asc(proposals.createdAt));
  });

  app.post("/proposals/:id/reject", async (request, reply) => {
    const params = idParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "The proposal id is not valid" });

    // Real users and roles arrive in session 4
    const decision = await rejectProposal(db, params.data.id, "user:demo");

    if (decision.result === "not_found") return reply.code(404).send({ error: "No such proposal" });
    if (decision.result === "already_decided") {
      return reply.code(409).send({ error: `This proposal is already ${decision.status}` });
    }
    return { id: params.data.id, status: decision.status };
  });

  return app;
}