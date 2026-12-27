import { randomUUID } from "node:crypto";
import { auditLog, createDb, problems, proposals } from "@storeops/db";
import { eq } from "drizzle-orm";
import { afterAll, expect, test } from "vitest";
import { buildApp } from "../src/app.js";
import { testUrl } from "./test-db.js";
import { signIn } from "./test-user.js";

const db = createDb(testUrl);
const app = buildApp(db, { logger: false });
const manager = await signIn(db, "manager");

afterAll(async () => {
  await app.close();
  await db.$client.end();
});

async function newProposal() {
  const [problem] = await db.insert(problems).values({ type: "store_offline", details: {} }).returning();
  if (!problem) throw new Error("The problem was not saved");
  const [proposal] = await db
    .insert(proposals)
    .values({ problemId: problem.id, kind: "move_orders", payload: {}, reasoning: "test", basedOn: [] })
    .returning();
  if (!proposal) throw new Error("The proposal was not saved");
  return proposal.id;
}

const reject = (id: string) => app.inject({ method: "POST", url: `/proposals/${id}/reject`, headers: manager.headers });

test("rejecting a proposal saves who decided and writes one audit row", async () => {
  const id = await newProposal();

  const response = await reject(id);

  expect(response.statusCode).toBe(200);
  const [saved] = await db.select().from(proposals).where(eq(proposals.id, id));
  expect(saved).toMatchObject({ status: "rejected", decidedBy: `user:${manager.id}` });
  expect(await db.$count(auditLog, eq(auditLog.entityId, id))).toBe(1);
});

test("ten clicks at the same moment: one wins, nine are refused", async () => {
  const id = await newProposal();

  const responses = await Promise.all(Array.from({ length: 10 }, () => reject(id)));

  const codes = responses.map((response) => response.statusCode).sort();
  expect(codes).toEqual([200, ...Array(9).fill(409)]);
  expect(await db.$count(auditLog, eq(auditLog.entityId, id))).toBe(1);
});

test("an unknown proposal is a 404, and a broken id is a 400", async () => {
  expect((await reject(randomUUID())).statusCode).toBe(404);
  expect((await reject("hello")).statusCode).toBe(400);
});