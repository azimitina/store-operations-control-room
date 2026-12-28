import Anthropic from "@anthropic-ai/sdk";
import { createDb, problems, stores } from "@storeops/db";
import { and, desc, eq } from "drizzle-orm";
import { type Run, runTool, toolDefinitions } from "./tools.js";

process.loadEnvFile("../../.env");

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is missing from .env");

// The agent's own database role: it can read and propose, nothing else
const run: Run = { db: createDb(url, "storeops_agent"), seen: new Map() };

const [offline] = await run.db
  .select({ code: stores.code, name: stores.name })
  .from(problems)
  .innerJoin(stores, eq(problems.storeId, stores.id))
  .where(and(eq(problems.type, "store_offline"), eq(problems.status, "open")))
  .orderBy(desc(problems.createdAt))
  .limit(1);
if (!offline) throw new Error("No store is offline. Run db:simulate first");

const question = `The store ${offline.name} (${offline.code}) is offline. Which customer orders are waiting there?`;
console.log("You:", question);

const client = new Anthropic();
const response = await client.messages.create({
  model: "claude-opus-5-6",
  max_tokens: 16000,
  tools: toolDefinitions, // new: what Claude may ask for
  messages: [{ role: "user", content: question }],
});

for (const block of response.content) {
  if (block.type === "text") console.log("\nClaude:", block.text);
  if (block.type === "tool_use") {
    console.log("\nClaude asks for:", block.name, block.input);
    console.log("\nYour program answers:");
    console.dir(await runTool(run, block.name, block.input), { depth: null });
  }
}

console.log("\nWhy Claude stopped:", response.stop_reason);

await run.db.$client.end();