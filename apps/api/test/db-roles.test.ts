import { auditLog, createDb, customers, orders, problems, proposals, refunds, stock } from "@storeops/db";
import { eq } from "drizzle-orm";
import { afterAll, expect, test } from "vitest";
import { newWorld } from "./fixtures.js";
import { testUrl } from "./test-db.js";

const owner = createDb(testUrl);
const api = createDb(testUrl, "storeops_api");
const agent = createDb(testUrl, "storeops_agent");

afterAll(async () => {
  await Promise.all([owner, api, agent].map((db) => db.$client.end()));
});

// 42501 is the code Postgres gives when you don't have the right to do something
const refused = { cause: { code: "42501" } };

async function newProblem() {
  const [problem] = await owner.insert(problems).values({ type: "store_offline", details: {} }).returning();
  if (!problem) throw new Error("The problem was not saved");
  return { problemId: problem.id, kind: "refund" as const, payload: {}, reasoning: "test", basedOn: [] };
}

test("the AI can propose, but it can't approve", async () => {
  const proposal = await newProblem();

  const [saved] = await agent.insert(proposals).values(proposal).returning();
  expect(saved?.status).toBe("proposed");

  // Not by changing its proposal, and not by saving one that is already approved
  await expect(agent.update(proposals).set({ status: "approved" })).rejects.toMatchObject(refused);
  await expect(agent.insert(proposals).values({ ...proposal, status: "approved" })).rejects.toMatchObject(refused);
});

test("the AI can't change orders or stock, or give money back", async () => {
  const world = await newWorld(owner);
  const order = await world.newOrder();

  await expect(agent.update(orders).set({ storeId: world.to.id })).rejects.toMatchObject(refused);
  await expect(agent.update(stock).set({ onHand: 99 })).rejects.toMatchObject(refused);
  const refund = { orderId: order.id, amountCents: 100, reason: "test" };
  await expect(agent.insert(refunds).values(refund)).rejects.toMatchObject(refused);
});

test("the AI can read a customer's name, but not their email", async () => {
  await newWorld(owner);

  expect((await agent.select({ name: customers.name }).from(customers).limit(1))[0]?.name).toBe("Ana");
  await expect(agent.select({ email: customers.email }).from(customers)).rejects.toMatchObject(refused);
});

test("the API can add to the audit log, but never change or delete it", async () => {
  const line = { actor: "test", event: "test", entityType: "test", entityId: "1", data: {} };
  const [saved] = await api.insert(auditLog).values(line).returning();
  if (!saved) throw new Error("The audit line was not saved");

  await expect(api.update(auditLog).set({ actor: "someone else" })).rejects.toMatchObject(refused);
  await expect(api.delete(auditLog).where(eq(auditLog.id, saved.id))).rejects.toMatchObject(refused);
});
