import Anthropic from "@anthropic-ai/sdk";
import { createDb, everyMinuteSendReplies, onSolveProblemJob, startQueue } from "@storeops/db";
import { pretendEmail } from "./pretend-email.js";
import { sendOutbox } from "./send-outbox.js";
import { solveProblem } from "./solve-problem.js";

process.loadEnvFile("../../.env");

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is missing from .env");

// Three connections with different rights: the queue manages its own tables, the agent can only
// read and propose, and sending replies needs the customer's email, which the agent can't see
const boss = await startQueue(url);
const agentDb = createDb(url, "storeops_agent");
const apiDb = createDb(url, "storeops_api");
const client = new Anthropic();

await onSolveProblemJob(boss, async (problemId, signal) => {
  try {
    await solveProblem(agentDb, client, problemId, signal);
  } catch (error) {
    console.error(`Problem ${problemId} failed:`, error);
    throw error; // pg-boss has to know, so it can try again
  }
});

// No AI here: this only sends replies that a person has already approved
await everyMinuteSendReplies(boss, async () => {
  const sent = await sendOutbox(apiDb, pretendEmail);
  if (sent > 0) console.log(`Customer replies sent: ${sent}`);
});

console.log("The worker is waiting for jobs. Press Ctrl+C to stop.");

// Ctrl+C: take no new jobs, and give the current one a moment to finish
process.once("SIGINT", async () => {
  console.log("Stopping...");
  await boss.stop();
  await agentDb.$client.end();
  await apiDb.$client.end();
});
