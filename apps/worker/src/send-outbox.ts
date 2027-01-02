import { auditLog, customers, type Db, messages, outbox, type Tx } from "@storeops/db";
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";

export type Email = { key: string; to: string; body: string };
// The caller chooses how to send: a real email service later, a fake one in tests
export type SendEmail = (email: Email) => Promise<void>;

const MAX_ATTEMPTS = 5;
const notePayload = z.strictObject({ messageId: z.uuid() });
const isWaiting = and(eq(outbox.kind, "send_customer_reply"), eq(outbox.status, "pending"));

// Tries every waiting note once, oldest first. Returns how many were sent
export async function sendOutbox(db: Db, sendEmail: SendEmail): Promise<number> {
  const waiting = await db.select({ id: outbox.id }).from(outbox).where(isWaiting).orderBy(asc(outbox.createdAt));

  let sent = 0;
  for (const { id } of waiting) {
    if (await sendNote(db, id, sendEmail)) sent += 1;
  }
  return sent;
}

async function sendNote(db: Db, id: string, sendEmail: SendEmail): Promise<boolean> {
  return db.transaction(async (tx) => {
    // 1. Lock the note. If another sender is already busy with it, skip it instead of waiting
    const [note] = await tx
      .select()
      .from(outbox)
      .where(and(eq(outbox.id, id), isWaiting))
      .for("update", { skipLocked: true });
    if (!note) return false;
    const attempts = note.attempts + 1;

    try {
      // 2. Send it. Every try uses the same key, so the email service can recognise a repeat
      await sendEmail(await readEmail(tx, note));
    } catch (error) {
      // 3a. It failed: keep the note for the next run, or give up after too many tries
      const status = attempts >= MAX_ATTEMPTS ? "failed" : "pending";
      await tx.update(outbox).set({ attempts, status }).where(eq(outbox.id, id));
      await writeAudit(tx, id, "reply.not_sent", { attempts, reason: String(error) });
      return false;
    }

    // 3b. It worked: this note is finished
    await tx.update(outbox).set({ attempts, status: "sent", sentAt: new Date() }).where(eq(outbox.id, id));
    await writeAudit(tx, id, "reply.sent", { attempts });
    return true;
  });
}

// The note only holds the id of our reply. Look up the text and the address
async function readEmail(tx: Tx, note: typeof outbox.$inferSelect): Promise<Email> {
  const { messageId } = notePayload.parse(note.payload);
  const [found] = await tx
    .select({ to: customers.email, body: messages.body })
    .from(messages)
    .innerJoin(customers, eq(messages.customerId, customers.id))
    .where(eq(messages.id, messageId));
  if (!found) throw new Error("The reply was not found");
  return { key: note.idempotencyKey, ...found };
}

async function writeAudit(tx: Tx, id: string, event: string, data: object) {
  await tx.insert(auditLog).values({ actor: "system", event, entityType: "outbox", entityId: id, data });
}
