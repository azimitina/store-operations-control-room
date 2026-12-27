import { type Db, problems, proposals, stores } from "@storeops/db";
import { asc, desc, eq } from "drizzle-orm";
import Fastify from "fastify";
import { z } from "zod";
import { approveProposal, rejectProposal } from "./decide.js";

const decisionParams = z.object({ id: z.uuid(), action: z.enum(["approve", "reject"]) });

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

  // Approve and reject answer in the same way, so they share one route
  app.post("/proposals/:id/:action", async (request, reply) => {
    const params = decisionParams.safeParse(request.params);
    if (!params.success) return reply.code(400).send({ error: "The address is not valid" });
    const { id, action } = params.data;

    // Real users and roles arrive in session 4
    const decide = action === "approve" ? approveProposal : rejectProposal;
    const decision = await decide(db, id, "user:demo");

    switch (decision.result) {
      case "done":
        return { id, status: decision.status };
      case "not_found":
        return reply.code(404).send({ error: "No such proposal" });
      case "already_decided":
        return reply.code(409).send({ error: `This proposal is already ${decision.status}` });
      case "refused":
        return reply.code(409).send({ error: decision.reason, status: decision.status });
    }
  });

  return app;
}