import { createDb, proposals } from "@storeops/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { newWorld } from "../../api/test/fixtures.js";
import { testUrl } from "../../api/test/test-db.js";
import { runAgent } from "../src/agent.js";
import type { Run } from "../src/run.js";
import { asksFor, pretendClaude, says } from "./pretend-claude.js";

const owner = createDb(testUrl); // builds the test data
const db = createDb(testUrl, "storeops_agent"); // the agent, with only its own rights

beforeAll(() => {
  vi.spyOn(console, "log").mockImplementation(() => {}); // the agent prints every turn, which hides the test results
});
afterAll(async () => {
  await owner.$client.end();
  await db.$client.end();
});

// An offline store with one waiting order for 2 lamps, and an online store that can take it
async function newProblem(options?: { freeAtTarget?: number }) {
  const world = await newWorld(owner, options);
  const order = await world.newOrder();
  const problem = await world.newProblem();

  const run: Run = { db, problemId: problem.id, offlineStoreId: world.from.id, seen: new Map() };
  const savedProposals = () => owner.select().from(proposals).where(eq(proposals.problemId, problem.id));

  // The three things a good agent asks for, in order
  const lookAtOrders = asksFor("get_waiting_orders", { storeCode: world.from.code });
  const lookAtStock = asksFor("find_stores_with_stock", { nearStoreCode: world.from.code, skus: [world.product.sku] });
  const propose = asksFor("propose_fix", {
    moves: [{ orderCode: order.code, toStoreCode: world.to.code }],
    reasoning: "It is the nearest store",
  });
  return { world, order, run, savedProposals, lookAtOrders, lookAtStock, propose };
}

test("the agent looks, proposes and stops", async () => {
  const { world, order, run, savedProposals, lookAtOrders, lookAtStock, propose } = await newProblem();
  const { client } = pretendClaude([lookAtOrders, lookAtStock, propose, says("Done")]);

  expect(await runAgent(client, run, "A store is offline")).toBe("Done");

  const [saved, ...others] = await savedProposals();
  expect(others).toEqual([]);
  expect(saved).toMatchObject({
    id: run.proposalId,
    status: "proposed",
    reasoning: "It is the nearest store",
    payload: { moves: [{ orderId: order.id, toStoreId: world.to.id }] },
  });
  // The versions come from the program, not from Claude
  expect(saved?.basedOn).toHaveLength(3);
  expect(saved?.basedOn).toContainEqual({ entity: "order", id: order.id, version: 1 });
});

test("a mistake goes back to Claude, and the run continues", async () => {
  const { run, savedProposals, lookAtOrders, lookAtStock, propose } = await newProblem();
  const wrongStore = asksFor("get_waiting_orders", { storeCode: "NOWHERE" });
  const { client, requests } = pretendClaude([wrongStore, lookAtOrders, lookAtStock, propose, says("Done")]);

  await runAgent(client, run, "A store is offline");

  expect(requests[1]?.messages.at(-1)?.content).toEqual([
    { type: "tool_result", tool_use_id: "call_1", content: "No store has the code NOWHERE", is_error: true },
  ]);
  expect(await savedProposals()).toHaveLength(1);
});

test("a plan without enough stock is refused", async () => {
  const { run, savedProposals, lookAtOrders, lookAtStock, propose } = await newProblem({ freeAtTarget: 1 });
  const { client, requests } = pretendClaude([lookAtOrders, lookAtStock, propose, says("I can't fix this")]);

  await runAgent(client, run, "A store is offline");

  expect(JSON.stringify(requests[3]?.messages.at(-1))).toContain("has 1 free units");
  expect(await savedProposals()).toEqual([]);
});

test("Claude can't propose something it never looked at", async () => {
  const { run, savedProposals, propose } = await newProblem();
  const { client, requests } = pretendClaude([propose, says("Sorry")]);

  await runAgent(client, run, "A store is offline");

  expect(JSON.stringify(requests[1]?.messages.at(-1))).toContain("with get_waiting_orders first");
  expect(await savedProposals()).toEqual([]);
});

test("two runs for the same problem save one proposal", async () => {
  const { run, savedProposals, lookAtOrders, lookAtStock, propose } = await newProblem();
  const script = [lookAtOrders, lookAtStock, propose, says("Done")];
  const first = pretendClaude(script);
  const second = pretendClaude(script);

  // Each run has its own memory, as if they were two separate programs
  await Promise.all([
    runAgent(first.client, { ...run, seen: new Map() }, "A store is offline"),
    runAgent(second.client, { ...run, seen: new Map() }, "A store is offline"),
  ]);

  expect(await savedProposals()).toHaveLength(1);
  // The slower run is told to stop
  const toldClaude = JSON.stringify([first.requests, second.requests]);
  expect(toldClaude).toContain("Another run already saved a proposal");
});

test("after a rejected proposal, a new run may propose again", async () => {
  const { run, savedProposals, lookAtOrders, lookAtStock, propose } = await newProblem();
  const script = [lookAtOrders, lookAtStock, propose, says("Done")];

  await runAgent(pretendClaude(script).client, { ...run, seen: new Map() }, "A store is offline");
  await owner.update(proposals).set({ status: "rejected" }).where(eq(proposals.problemId, run.problemId));
  await runAgent(pretendClaude(script).client, { ...run, seen: new Map() }, "A store is offline");

  expect(await savedProposals()).toHaveLength(2);
});

test("a run that never finishes stops after 10 turns", async () => {
  const { run, lookAtOrders } = await newProblem();
  const { client, requests } = pretendClaude([lookAtOrders]);

  await expect(runAgent(client, run, "A store is offline")).rejects.toThrow("did not finish in 10 turns");
  expect(requests).toHaveLength(10);
});

test("an answer that was cut off is an error, not a result", async () => {
  const { run } = await newProblem();
  const { client } = pretendClaude([says("I think we should", "max_tokens")]);

  await expect(runAgent(client, run, "A store is offline")).rejects.toThrow("stopped early: max_tokens");
});
