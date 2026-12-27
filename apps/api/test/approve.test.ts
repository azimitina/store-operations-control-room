import { auditLog, createDb, orders, proposals, stock, stores } from "@storeops/db";
import { and, eq, sql } from "drizzle-orm";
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

const decide = (id: string, action: "approve" | "reject") =>
  app.inject({ method: "POST", url: `/proposals/${id}/${action}`, headers: manager.headers });

async function statusOf(id: string) {
  const [row] = await db.select().from(proposals).where(eq(proposals.id, id));
  return row?.status;
}

async function storeOf(orderId: string) {
  const [row] = await db.select().from(orders).where(eq(orders.id, orderId));
  return row?.storeId;
}

test("approving moves the order and its reserved stock", async () => {
  const world = await newWorld(db);
  const order = await world.newOrder();
  const id = await world.proposeMove(order.id);

  const response = await decide(id, "approve");

  expect(response.statusCode).toBe(200);
  expect(await statusOf(id)).toBe("applied");
  expect(await storeOf(order.id)).toBe(world.to.id);
  expect(await world.stockAt(world.from.id)).toMatchObject({ reserved: 0, version: 2 });
  expect(await world.stockAt(world.to.id)).toMatchObject({ reserved: 2, version: 2 });
});

test("ten approvals at the same moment move the stock once", async () => {
  const world = await newWorld(db);
  const order = await world.newOrder();
  const id = await world.proposeMove(order.id);

  const responses = await Promise.all(Array.from({ length: 10 }, () => decide(id, "approve")));

  const codes = responses.map((response) => response.statusCode).sort();
  expect(codes).toEqual([200, ...Array(9).fill(409)]);
  expect(await world.stockAt(world.to.id)).toMatchObject({ reserved: 2, version: 2 });
  const applied = and(eq(auditLog.entityId, id), eq(auditLog.event, "proposal.applied"));
  expect(await db.$count(auditLog, applied)).toBe(1);
});

test("approve and reject at the same moment: only one counts", async () => {
  const world = await newWorld(db);
  const order = await world.newOrder();
  const id = await world.proposeMove(order.id);

  const responses = await Promise.all([decide(id, "approve"), decide(id, "reject")]);

  expect(responses.map((response) => response.statusCode).sort()).toEqual([200, 409]);
  const moved = (await storeOf(order.id)) === world.to.id;
  expect(await statusOf(id)).toBe(moved ? "applied" : "rejected");
});

test("a stale approval is refused and changes nothing", async () => {
  const world = await newWorld(db);
  const order = await world.newOrder();
  const id = await world.proposeMove(order.id);

  // Somebody buys a lamp at the target store after the proposal was written
  await db
    .update(stock)
    .set({ onHand: sql`${stock.onHand} - 1`, version: sql`${stock.version} + 1` })
    .where(eq(stock.storeId, world.to.id));

  const response = await decide(id, "approve");

  expect(response.statusCode).toBe(409);
  expect(response.json()).toEqual({ error: "Stock changed since the proposal", status: "withdrawn" });
  expect(await statusOf(id)).toBe("withdrawn");
  expect(await storeOf(order.id)).toBe(world.from.id);
  expect(await world.stockAt(world.to.id)).toMatchObject({ reserved: 0 });
});

test("two proposals want the last lamps: one gets them, the other is withdrawn", async () => {
  const world = await newWorld(db, { freeAtTarget: 2 });
  const first = await world.newOrder();
  const second = await world.newOrder();
  const ids = [await world.proposeMove(first.id), await world.proposeMove(second.id)];

  await Promise.all(ids.map((id) => decide(id, "approve")));

  const statuses = await Promise.all(ids.map(statusOf));
  expect(statuses.sort()).toEqual(["applied", "withdrawn"]);
  expect(await world.stockAt(world.to.id)).toMatchObject({ onHand: 2, reserved: 2 });
});

test("a proposal is withdrawn if the target store went offline", async () => {
  const world = await newWorld(db);
  const order = await world.newOrder();
  const id = await world.proposeMove(order.id);
  await db.update(stores).set({ status: "offline" }).where(eq(stores.id, world.to.id));

  expect((await decide(id, "approve")).statusCode).toBe(409);
  expect(await statusOf(id)).toBe("withdrawn");
  expect(await storeOf(order.id)).toBe(world.from.id);
});

test("a proposal that hides what it looked at is refused", async () => {
  const world = await newWorld(db);
  const order = await world.newOrder();
  const id = await world.proposeMove(order.id, { evidence: false });

  expect((await decide(id, "approve")).statusCode).toBe(409);
  expect(await statusOf(id)).toBe("failed");
  expect(await storeOf(order.id)).toBe(world.from.id);
});
