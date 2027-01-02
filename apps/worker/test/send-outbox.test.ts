import { randomUUID } from "node:crypto";
import { createDb, customers, messages, outbox, problems, proposals } from "@storeops/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, expect, test } from "vitest";
import { type Email, sendOutbox } from "../src/send-outbox.js";
import { testUrl } from "../../api/test/test-db.js";

const db = createDb(testUrl);
const apiDb = createDb(testUrl, "storeops_api");

beforeEach(async () => {
  // Start with an empty outbox, so notes from other tests don't count
  await db.delete(outbox);
});

afterAll(async () => {
  await apiDb.$client.end();
  await db.$client.end();
});

// A pretend email service. Like many real ones, it ignores a key it has already seen
function fakeEmailService() {
  const delivered = new Map<string, Email>();
  const send = async (email: Email) => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    if (!delivered.has(email.key)) delivered.set(email.key, email);
  };
  return { delivered, send };
}

// An approved reply with its note waiting in the outbox
async function newNote() {
  const email = `${randomUUID()}@example.com`;
  const [customer] = await db.insert(customers).values({ name: "Ana", email }).returning();
  if (!customer) throw new Error("The customer was not saved");
  const [answer] = await db
    .insert(messages)
    .values({ customerId: customer.id, direction: "outbound", body: "Sorry about that!", status: "answered" })
    .returning();
  const [problem] = await db.insert(problems).values({ type: "customer_complaint", details: {} }).returning();
  if (!answer || !problem) throw new Error("The reply or the problem was not saved");
  const [proposal] = await db
    .insert(proposals)
    .values({ problemId: problem.id, kind: "reply", payload: {}, reasoning: "test", basedOn: [], status: "applied" })
    .returning();
  if (!proposal) throw new Error("The proposal was not saved");
  const [note] = await db
    .insert(outbox)
    .values({
      proposalId: proposal.id,
      kind: "send_customer_reply",
      payload: { messageId: answer.id },
      idempotencyKey: `reply:${proposal.id}`,
    })
    .returning();
  if (!note) throw new Error("The note was not saved");
  return { id: note.id, key: note.idempotencyKey, email };
}

async function readNote(id: string) {
  const [note] = await db.select().from(outbox).where(eq(outbox.id, id));
  return note;
}

test("a waiting reply is sent to the customer and marked as sent", async () => {
  const note = await newNote();
  const service = fakeEmailService();

  expect(await sendOutbox(apiDb, service.send)).toBe(1);

  expect([...service.delivered.values()]).toEqual([{ key: note.key, to: note.email, body: "Sorry about that!" }]);
  expect(await readNote(note.id)).toMatchObject({ status: "sent", attempts: 1 });
  // Nothing is left for the next run
  expect(await sendOutbox(apiDb, service.send)).toBe(0);
});

test("five senders at the same moment send each reply once", async () => {
  await newNote();
  await newNote();
  let calls = 0;
  const send = async () => {
    calls += 1;
    await new Promise((resolve) => setTimeout(resolve, 20));
  };

  await Promise.all(Array.from({ length: 5 }, () => sendOutbox(apiDb, send)));

  expect(calls).toBe(2);
});

test("the email went out but we never heard back: the customer still gets one", async () => {
  const note = await newNote();
  const service = fakeEmailService();
  const sendButLoseTheAnswer = async (email: Email) => {
    await service.send(email);
    throw new Error("The connection was lost");
  };

  expect(await sendOutbox(apiDb, sendButLoseTheAnswer)).toBe(0);
  expect(await readNote(note.id)).toMatchObject({ status: "pending", attempts: 1 });
  expect(await sendOutbox(apiDb, service.send)).toBe(1);

  // Two tries with the same key, one email
  expect(await readNote(note.id)).toMatchObject({ status: "sent", attempts: 2 });
  expect(service.delivered.size).toBe(1);
});

test("after five failed tries it gives up, so a person can look at it", async () => {
  const note = await newNote();
  let calls = 0;
  const alwaysFails = async () => {
    calls += 1;
    throw new Error("The email service is down");
  };

  for (let run = 1; run <= 6; run += 1) await sendOutbox(apiDb, alwaysFails);

  expect(calls).toBe(5);
  expect(await readNote(note.id)).toMatchObject({ status: "failed", attempts: 5 });
});
