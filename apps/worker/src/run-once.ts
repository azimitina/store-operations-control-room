import Anthropic from "@anthropic-ai/sdk";
import { createDb, problems, proposals, stores } from "@storeops/db";
import { and, desc, eq, inArray, notExists } from "drizzle-orm";
import { runAgent } from "./agent.js";
import type { Run } from "./run.js";

process.loadEnvFile("../../.env");

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is missing from .env");

// The agent's own database role: it can read and propose, nothing else
const db = createDb(url, "storeops_agent");

// The newest store that went offline and has no proposal waiting or applied
const [offline] = await db
  .select({ problemId: problems.id, storeId: stores.id, code: stores.code, name: stores.name })
  .from(problems)
  .innerJoin(stores, eq(problems.storeId, stores.id))
  .where(
    and(
      eq(problems.type, "store_offline"),
      eq(problems.status, "open"),
      notExists(
        db
          .select()
          .from(proposals)
          .where(
            and(eq(proposals.problemId, problems.id), inArray(proposals.status, ["proposed", "approved", "applied"])),
          ),
      ),
    ),
  )
  .orderBy(desc(problems.createdAt))
  .limit(1);
if (!offline) throw new Error("No offline store needs a proposal. Run db:simulate first");

const run: Run = { db, problemId: offline.problemId, offlineStoreId: offline.storeId, seen: new Map() };

// Claude doesn't know what time it is, so tell it. Times from the database are in UTC too
const problem = `It is now ${new Date().toISOString()} (UTC). The store ${offline.name} (${offline.code}) is offline. Propose where its waiting orders should go.`;
console.log("Problem:", problem, "\n");

const conclusion = await runAgent(new Anthropic(), run, problem);
console.log("\nClaude:", conclusion);
console.log(run.proposalId ? `\nProposal ${run.proposalId} is waiting for a decision.` : "\nClaude did not propose anything.");

await db.$client.end();
