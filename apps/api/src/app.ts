import { type Db, problems, proposals, stores } from "@storeops/db";
import { asc, desc, eq } from "drizzle-orm";
import Fastify from "fastify";
import { z } from "zod";
import { findUser, type User } from "./auth.js";
import { approveProposal, rejectProposal } from "./decide.js";

// Tells TypeScript that every request can carry the person who sent it
declare module "fastify" {
  interface FastifyRequest {
    user: User | null;
  }
}

const decisionParams = z.object({ id: z.uuid(), action: z.enum(["approve", "reject"]) });

// Builds the API but doesn't start it, so tests can use it without opening a port
export function buildApp(db: Db, { logger = true } = {}) {
  const app = Fastify({ logger });

  app.get("/health", async () => {
    return { status: "ok" };
  });

  // Runs before every route except /health: no valid token, no answer
  app.decorateRequest("user", null);
  app.addHook("onRequest", async (request, reply) => {
    if (request.routeOptions.url === "/health") return;
    request.user = (await findUser(db, request.headers.authorization)) ?? null;
    if (!request.user) return reply.code(401).send({ error: "Sign in first" });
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

    const decide = action === "approve" ? approveProposal : rejectProposal;
    if (!request.user) throw new Error("The sign-in check did not run");
    const decision = await decide(db, id, request.user);

    switch (decision.result) {
      case "done":
        return { id, status: decision.status };
      case "not_found":
        return reply.code(404).send({ error: "No such proposal" });
      case "forbidden":
        return reply.code(403).send({ error: "Your role is not allowed to do this" });
      case "already_decided":
        return reply.code(409).send({ error: `This proposal is already ${decision.status}` });
      case "refused":
        return reply.code(409).send({ error: decision.reason, status: decision.status });
    }
  });

  return app;
}