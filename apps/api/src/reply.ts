import { messages, outbox, type Tx } from "@storeops/db";
import type { ProposalAction } from "@storeops/shared";
import { eq } from "drizzle-orm";
import { invalid, type Outcome, stale } from "./outcome.js";

type Reply = Extract<ProposalAction, { kind: "reply" }>["payload"];

// Saves the reply and a note to send it. It doesn't send anything itself
export async function replyToCustomer(tx: Tx, payload: Reply, proposalId: string): Promise<Outcome> {
  // 1. Lock the customer's message. A second reply to it has to wait here until we finish
  const [question] = await tx.select().from(messages).where(eq(messages.id, payload.messageId)).for("update");
  if (!question) return invalid("The message does not exist");
  if (question.direction !== "inbound") return invalid("This message is not from a customer");

  // 2. Messages have no version. Their status tells us if somebody answered first
  if (question.status !== "new") return stale("Somebody already answered this message");

  // 3. Every check passed: save our reply, and mark the question as answered
  const [answer] = await tx
    .insert(messages)
    .values({
      customerId: question.customerId,
      orderId: question.orderId,
      direction: "outbound",
      body: payload.body,
      status: "answered",
    })
    .returning();
  if (!answer) throw new Error("The reply was not saved");
  await tx.update(messages).set({ status: "answered" }).where(eq(messages.id, question.id));

  // 4. Same transaction: leave a note in the outbox, so the reply can't be saved and then forgotten.
  // The key is always the same for this proposal, and Postgres refuses the same key twice
  await tx.insert(outbox).values({
    proposalId,
    kind: "send_customer_reply",
    payload: { messageId: answer.id },
    idempotencyKey: `reply:${proposalId}`,
  });
  return { result: "ok" };
}
