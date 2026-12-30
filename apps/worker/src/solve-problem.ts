import type Anthropic from "@anthropic-ai/sdk";
import { type Db, problems, proposals, stores } from "@storeops/db";
import { and, eq, inArray } from "drizzle-orm";
import { runAgent } from "./agent.js";
import type { Run } from "./run.js";

// Runs the agent for one problem. It's safe to call twice: the second time there is nothing left to do
export async function solveProblem(
  db: Db,
  client: Anthropic,
  problemId: string,
  signal?: AbortSignal,
): Promise<void> {
  // 1. Read the problem as it is now. The job may have waited for a while
  const [problem] = await db
    .select({ type: problems.type, status: problems.status, storeId: stores.id, code: stores.code, name: stores.name })
    .from(problems)
    .innerJoin(stores, eq(problems.storeId, stores.id))
    .where(eq(problems.id, problemId));
  if (!problem || problem.status !== "open" || problem.type !== "store_offline") {
    console.log(`Problem ${problemId}: nothing to do`);
    return;
  }

  // 2. Check before paying for a run. This saves money; the unique index in Postgres is what keeps it correct
  const live = await db
    .select({ id: proposals.id })
    .from(proposals)
    .where(and(eq(proposals.problemId, problemId), inArray(proposals.status, ["proposed", "approved", "applied"])));
  if (live.length > 0) {
    console.log(`Problem ${problemId}: it already has a proposal`);
    return;
  }

  // 3. Run the agent. Claude doesn't know what time it is, so tell it. Times from the database are in UTC too
  const run: Run = { db, problemId, offlineStoreId: problem.storeId, seen: new Map() };
  const question = `It is now ${new Date().toISOString()} (UTC). The store ${problem.name} (${problem.code}) is offline. Propose where its waiting orders should go.`;
  console.log("Problem:", question, "\n");

  const conclusion = await runAgent(client, run, question, signal);
  console.log("\nClaude:", conclusion);
  console.log(run.proposalId ? `\nProposal ${run.proposalId} is waiting for a decision.` : "\nClaude did not propose anything.");
}
