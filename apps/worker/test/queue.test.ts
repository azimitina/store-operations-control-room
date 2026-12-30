import { addSolveProblemJob, createDb, onSolveProblemJob, proposals, startQueue } from "@storeops/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { newWorld } from "../../api/test/fixtures.js";
import { testUrl } from "../../api/test/test-db.js";
import { solveProblem } from "../src/solve-problem.js";
import { asksFor, neverAnswers, pretendClaude, says } from "./pretend-claude.js";

const owner = createDb(testUrl);
const db = createDb(testUrl, "storeops_agent");
const boss = await startQueue(testUrl);

// The problems that the worker was given. Each test looks for its own
const handled: string[] = [];
let solve: (problemId: string, signal: AbortSignal) => Promise<void> = async () => {};

beforeAll(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  await onSolveProblemJob(boss, async (problemId, signal) => {
    handled.push(problemId);
    await solve(problemId, signal);
  });
});
afterAll(async () => {
  await boss.stop();
  await owner.$client.end();
  await db.$client.end();
});

// An offline store with one waiting order, and a pretend Claude that moves it
async function newProblem() {
  const world = await newWorld(owner);
  const order = await world.newOrder();
  const problem = await world.newProblem();
  const claude = pretendClaude([
    asksFor("get_waiting_orders", { storeCode: world.from.code }),
    asksFor("find_stores_with_stock", { nearStoreCode: world.from.code, skus: [world.product.sku] }),
    asksFor("propose_fix", {
      moves: [{ orderCode: order.code, toStoreCode: world.to.code }],
      reasoning: "It is the nearest store",
    }),
    says("Done"),
  ]);
  const savedProposals = () => owner.select().from(proposals).where(eq(proposals.problemId, problem.id));
  return { problem, claude, savedProposals };
}

test("a job starts the agent, and the agent saves a proposal", async () => {
  const { problem, claude, savedProposals } = await newProblem();
  solve = (problemId) => solveProblem(db, claude.client, problemId);

  await owner.transaction((tx) => addSolveProblemJob(boss, tx, problem.id));

  await vi.waitFor(async () => expect(await savedProposals()).toHaveLength(1), { timeout: 10_000, interval: 100 });
}, 15_000);

test("a job that comes twice costs one run", async () => {
  const { problem, claude, savedProposals } = await newProblem();

  await solveProblem(db, claude.client, problem.id);
  const callsAfterFirst = claude.requests.length;
  await solveProblem(db, claude.client, problem.id);

  expect(claude.requests).toHaveLength(callsAfterFirst);
  expect(await savedProposals()).toHaveLength(1);
});

test("if the transaction is rolled back, there is no job", async () => {
  const { problem } = await newProblem();
  const next = await newProblem();
  solve = async () => {};

  await expect(
    owner.transaction(async (tx) => {
      await addSolveProblemJob(boss, tx, problem.id);
      throw new Error("Something else went wrong");
    }),
  ).rejects.toThrow("Something else went wrong");

  // Jobs come in order, so when this later one arrives, the first one is never coming
  await owner.transaction((tx) => addSolveProblemJob(boss, tx, next.problem.id));
  await vi.waitFor(() => expect(handled).toContain(next.problem.id), { timeout: 10_000, interval: 100 });
  expect(handled).not.toContain(problem.id);
}, 15_000);

test("a run that takes too long is stopped", async () => {
  const { problem, savedProposals } = await newProblem();
  const claude = neverAnswers();
  let outcome = "still running";
  solve = async (problemId, signal) => {
    try {
      await solveProblem(db, claude.client, problemId, signal);
      outcome = "finished";
    } catch (error) {
      outcome = "stopped";
      throw error;
    }
  };

  await owner.transaction((tx) =>
    addSolveProblemJob(boss, tx, problem.id, { expireInSeconds: 1, retryLimit: 0 }),
  );

  await vi.waitFor(() => expect(outcome).toBe("stopped"), { timeout: 10_000, interval: 100 });
  expect(claude.cancelled()).toBe(1); // the request to Claude is cancelled too, so we stop paying
  expect(await savedProposals()).toEqual([]);
}, 15_000);
