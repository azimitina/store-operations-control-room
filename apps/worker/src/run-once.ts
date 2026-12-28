import Anthropic from "@anthropic-ai/sdk";
import { createDb, problems, stores } from "@storeops/db";
import { and, desc, eq } from "drizzle-orm";
import { runAgent } from "./agent.js";
import type { Run } from "./tools.js";

process.loadEnvFile("../../.env");

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is missing from .env");

// The agent's own database role: it can read and propose, nothing else
const run: Run = { db: createDb(url, "storeops_agent"), seen: new Map() };

// The newest store that went offline
const [offline] = await run.db
  .select({ code: stores.code, name: stores.name })
  .from(problems)
  .innerJoin(stores, eq(problems.storeId, stores.id))
  .where(and(eq(problems.type, "store_offline"), eq(problems.status, "open")))
  .orderBy(desc(problems.createdAt))
  .limit(1);
if (!offline) throw new Error("No store is offline. Run db:simulate first");

const problem = `The store ${offline.name} (${offline.code}) is offline. Where should its waiting orders go?`;
console.log("Problem:", problem, "\n");

const conclusion = await runAgent(new Anthropic(), run, problem);
console.log("\nClaude:", conclusion);

await run.db.$client.end();
