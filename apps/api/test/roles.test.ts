import { createDb, problems, proposals } from "@storeops/db";
import { eq } from "drizzle-orm";
import { afterAll, expect, test } from "vitest";
import { buildApp } from "../src/app.js";
import { mayApprove } from "../src/roles.js";
import { newWorld } from "./fixtures.js";
import { testUrl } from "./test-db.js";
import { signIn } from "./test-user.js";

const db = createDb(testUrl);
const app = buildApp(db, { logger: false });
const viewer = await signIn(db, "viewer");
const operator = await signIn(db, "operator");

afterAll(async () => {
  await app.close();
  await db.$client.end();
});

type Headers = Record<string, string>;
const decide = (id: string, action: "approve" | "reject", headers: Headers) =>
  app.inject({ method: "POST", url: `/proposals/${id}/${action}`, headers });

async function newMove() {
  const world = await newWorld(db);
  const order = await world.newOrder();
  return world.proposeMove(order.id);
}

async function newRefund() {
  const [problem] = await db.insert(problems).values({ type: "customer_complaint", details: {} }).returning();
  if (!problem) throw new Error("The problem was not saved");
  const [proposal] = await db
    .insert(proposals)
    .values({ problemId: problem.id, kind: "refund", payload: {}, reasoning: "test", basedOn: [] })
    .returning();
  if (!proposal) throw new Error("The proposal was not saved");
  return proposal.id;
}

async function statusOf(id: string) {
  const [row] = await db.select().from(proposals).where(eq(proposals.id, id));
  return row?.status;
}

test("without a valid token you can't read or decide anything", async () => {
  const id = await newMove();

  expect((await app.inject({ url: "/proposals" })).statusCode).toBe(401);
  expect((await decide(id, "approve", {})).statusCode).toBe(401);
  expect((await decide(id, "approve", { authorization: "Bearer made-up" })).statusCode).toBe(401);
  expect(await statusOf(id)).toBe("proposed");
  // Anyone may ask if the API is running
  expect((await app.inject({ url: "/health" })).statusCode).toBe(200);
});

test("a viewer can look, but can't decide", async () => {
  const id = await newMove();

  expect((await app.inject({ url: "/proposals", headers: viewer.headers })).statusCode).toBe(200);
  expect((await decide(id, "approve", viewer.headers)).statusCode).toBe(403);
  expect((await decide(id, "reject", viewer.headers)).statusCode).toBe(403);
  expect(await statusOf(id)).toBe("proposed");
});

test("an operator can approve a move, but not a refund", async () => {
  const move = await newMove();
  const refund = await newRefund();

  expect((await decide(move, "approve", operator.headers)).statusCode).toBe(200);
  expect((await decide(refund, "approve", operator.headers)).statusCode).toBe(403);
  // The refund still waits, so a manager can decide
  expect(await statusOf(refund)).toBe("proposed");
  expect(mayApprove("manager", "refund")).toBe(true);
});
