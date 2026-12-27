import { createDb, orders, problems, proposals, refunds } from "@storeops/db";
import { eq } from "drizzle-orm";
import { afterAll, expect, test } from "vitest";
import { buildApp } from "../src/app.js";
import { newWorld } from "./fixtures.js";
import { testUrl } from "./test-db.js";
import { signIn } from "./test-user.js";

const db = createDb(testUrl);
const app = buildApp(db, { logger: false });
const manager = await signIn(db, "manager");

afterAll(async () => {
  await app.close();
  await db.$client.end();
});

const approve = (id: string) => app.inject({ method: "POST", url: `/proposals/${id}/approve`, headers: manager.headers });

// An order of 20 euros that the customer already collected
async function collectedOrder() {
  const world = await newWorld(db);
  const { id } = await world.newOrder();
  await db.update(orders).set({ status: "collected" }).where(eq(orders.id, id));
  return id;
}

// A refund proposal, with the version of the order as it is right now
async function proposeRefund(orderId: string, amountCents: number) {
  const [order] = await db.select().from(orders).where(eq(orders.id, orderId));
  if (!order) throw new Error("The order was not found");
  const [problem] = await db.insert(problems).values({ type: "customer_complaint", orderId, details: {} }).returning();
  if (!problem) throw new Error("The problem was not saved");
  const [proposal] = await db
    .insert(proposals)
    .values({
      problemId: problem.id,
      kind: "refund",
      payload: { orderId, amountCents, reason: "Broken lamp" },
      reasoning: "test",
      basedOn: [{ entity: "order", id: orderId, version: order.version }],
    })
    .returning();
  if (!proposal) throw new Error("The proposal was not saved");
  return proposal.id;
}

// Every refund saved for this order, in cents
async function refundsOf(orderId: string) {
  const rows = await db.select().from(refunds).where(eq(refunds.orderId, orderId));
  return rows.map((row) => row.amountCents);
}

async function statusOf(id: string) {
  const [row] = await db.select().from(proposals).where(eq(proposals.id, id));
  return row?.status;
}

test("ten approvals at the same moment refund the customer once", async () => {
  const orderId = await collectedOrder();
  const id = await proposeRefund(orderId, 1000);

  const responses = await Promise.all(Array.from({ length: 10 }, () => approve(id)));

  const codes = responses.map((response) => response.statusCode).sort();
  expect(codes).toEqual([200, ...Array(9).fill(409)]);
  expect(await refundsOf(orderId)).toEqual([1000]);
});

test("two refund proposals for the same order: only one is paid", async () => {
  const orderId = await collectedOrder();
  const ids = [await proposeRefund(orderId, 1000), await proposeRefund(orderId, 1000)];

  await Promise.all(ids.map(approve));

  const statuses = await Promise.all(ids.map(statusOf));
  expect(statuses.sort()).toEqual(["applied", "withdrawn"]);
  expect(await refundsOf(orderId)).toEqual([1000]);
});

test("refunds together can never be more than the customer paid", async () => {
  const orderId = await collectedOrder();
  await approve(await proposeRefund(orderId, 1500));

  // This proposal knows the newest version, so only the total can stop it
  const id = await proposeRefund(orderId, 501);
  const response = await approve(id);

  expect(response.statusCode).toBe(409);
  expect(await statusOf(id)).toBe("failed");
  expect(await refundsOf(orderId)).toEqual([1500]);
});
