import { sql } from "drizzle-orm";
import { fromDrizzle, PgBoss, type QueueOptions } from "pg-boss";
import type { Tx } from "./client.js";

const SOLVE_PROBLEM = "solve-problem";
const SEND_REPLIES = "send-replies";
// A job holds only the id. The worker reads the rest when it starts, so it never works with old facts
type SolveProblem = { problemId: string };

// pg-boss keeps the jobs in its own tables in our database, in a separate schema called "pgboss"
export async function startQueue(url: string): Promise<PgBoss> {
  const boss = new PgBoss(url);
  boss.on("error", (error) => console.error("Queue error:", error));
  await boss.start();
  // This does nothing if the queue already exists
  await boss.createQueue(SOLVE_PROBLEM, {
    retryLimit: 2, // after a failure, try 2 more times
    retryDelay: 10, // wait about 10 seconds first, and longer the second time
    retryBackoff: true,
    expireInSeconds: 300, // a job that takes longer than 5 minutes counts as failed
  });
  // No retries here: the outbox remembers what is still waiting, and the next minute is the retry
  await boss.createQueue(SEND_REPLIES, { retryLimit: 0 });
  return boss;
}

// Takes a Tx, so the job is saved together with the problem, or not at all.
// The options replace the ones of the queue for this job. The tests use them for shorter times
export async function addSolveProblemJob(boss: PgBoss, tx: Tx, problemId: string, options: QueueOptions = {}) {
  const job: SolveProblem = { problemId };
  await boss.send(SOLVE_PROBLEM, job, { ...options, db: fromDrizzle(tx, sql) });
}

// Handles one job at a time. If handle throws, pg-boss tries the job again later.
// The signal says "stop" when the job runs out of time, or when the worker has to close
export async function onSolveProblemJob(
  boss: PgBoss,
  handle: (problemId: string, signal: AbortSignal) => Promise<void>,
) {
  await boss.work<SolveProblem>(SOLVE_PROBLEM, async (jobs) => {
    for (const job of jobs) await handle(job.data.problemId, job.signal);
  });
}

// Runs once a minute, even with several workers: pg-boss makes one job, and one worker gets it
export async function everyMinuteSendReplies(boss: PgBoss, handle: () => Promise<void>) {
  await boss.work(SEND_REPLIES, handle);
  await boss.schedule(SEND_REPLIES, "* * * * *");
}
