import Anthropic from "@anthropic-ai/sdk";
import { createDb, onSolveProblemJob, startQueue } from "@storeops/db";
import { solveProblem } from "./solve-problem.js";

process.loadEnvFile("../../.env");

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is missing from .env");

// Two connections with different rights: the queue manages its own tables,
// and the agent can still only read and propose
const boss = await startQueue(url);
const db = createDb(url, "storeops_agent");
const client = new Anthropic();

await onSolveProblemJob(boss, async (problemId, signal) => {
  try {
    await solveProblem(db, client, problemId, signal);
  } catch (error) {
    console.error(`Problem ${problemId} failed:`, error);
    throw error; // pg-boss has to know, so it can try again
  }
});
console.log("The worker is waiting for jobs. Press Ctrl+C to stop.");

// Ctrl+C: take no new jobs, and give the current one a moment to finish
process.once("SIGINT", async () => {
  console.log("Stopping...");
  await boss.stop();
  await db.$client.end();
});
