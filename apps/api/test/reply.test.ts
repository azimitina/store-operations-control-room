import { randomUUID } from "node:crypto";
import { createDb, customers, messages, outbox, problems, proposals } from "@storeops/db";
import { and, eq } from "drizzle-orm";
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

const approve = (id: string) => app.inject({ method: "POST", url: `/proposals/${id}/approve`, headers: manager.headers });

// A customer who just wrote to us
async function newQuestion() {
  const [customer] = await db.insert(customers).values({ name: "Ana", email: `${randomUUID()}@example.com` }).returning();
  if (!customer) throw new Error("The customer was not saved");
  const [question] = await db
    .insert(messages)
    .values({ customerId: customer.id, direction: "inbound", body: "My lamp is broken" })
    .returning();
  if (!question) throw new Error("The message was not saved");
  return question;
}

async function proposeReply(messageId: string) {
  const [problem] = await db.insert(problems).values({ type: "customer_complaint", messageId, details: {} }).returning();
  if (!problem) throw new Error("The problem was not saved");
  const [proposal] = await db
    .insert(proposals)
    .values({
      problemId: problem.id,
      kind: "reply",
      payload: { messageId, body: "Sorry about that! We will help you." },
      reasoning: "test",
      basedOn: [],
    })
    .returning();
  if (!proposal) throw new Error("The proposal was not saved");
  return proposal.id;
}

const repliesTo = (customerId: string) =>
  db.select().from(messages).where(and(eq(messages.customerId, customerId), eq(messages.direction, "outbound")));

const notesFor = (proposalId: string) => db.select().from(outbox).where(eq(outbox.proposalId, proposalId));

async function statusOf(id: string) {
  const [row] = await db.select().from(proposals).where(eq(proposals.id, id));
  return row?.status;
}

test("approving a reply saves it and leaves one note in the outbox", async () => {
  const question = await newQuestion();
  const id = await proposeReply(question.id);

  expect((await approve(id)).statusCode).toBe(200);

  const [answer] = await repliesTo(question.customerId);
  expect(answer?.body).toBe("Sorry about that! We will help you.");
  const [asked] = await db.select().from(messages).where(eq(messages.id, question.id));
  expect(asked?.status).toBe("answered");
  expect(await notesFor(id)).toMatchObject([
    { kind: "send_customer_reply", status: "pending", payload: { messageId: answer?.id } },
  ]);
});

test("ten approvals at the same moment leave one reply and one note", async () => {
  const question = await newQuestion();
  const id = await proposeReply(question.id);

  await Promise.all(Array.from({ length: 10 }, () => approve(id)));

  expect(await repliesTo(question.customerId)).toHaveLength(1);
  expect(await notesFor(id)).toHaveLength(1);
});

test("two replies to the same message: the customer gets only one", async () => {
  const question = await newQuestion();
  const ids = [await proposeReply(question.id), await proposeReply(question.id)];

  await Promise.all(ids.map(approve));

  const statuses = await Promise.all(ids.map(statusOf));
  expect(statuses.sort()).toEqual(["applied", "withdrawn"]);
  expect(await repliesTo(question.customerId)).toHaveLength(1);
});

test("if the note can't be saved, the reply isn't saved either", async () => {
  const question = await newQuestion();
  const id = await proposeReply(question.id);
  // Take the key first, so Postgres refuses the note at the last step
  await db.insert(outbox).values({
    proposalId: id,
    kind: "send_customer_reply",
    payload: {},
    idempotencyKey: `reply:${id}`,
  });

  expect((await approve(id)).statusCode).toBe(500);

  expect(await repliesTo(question.customerId)).toHaveLength(0);
  expect(await statusOf(id)).toBe("proposed");
});
