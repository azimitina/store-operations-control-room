import { orders, refunds, type Tx } from "@storeops/db";
import type { BasedOn, ProposalAction } from "@storeops/shared";
import { eq, sql } from "drizzle-orm";
import { invalid, type Outcome, stale } from "./outcome.js";

type Refund = Extract<ProposalAction, { kind: "refund" }>["payload"];

// Saves a refund, but never more than the customer paid
export async function refundOrder(tx: Tx, payload: Refund, basedOn: BasedOn): Promise<Outcome> {
  // 1. Lock the order. A second refund for the same order has to wait here until we finish
  const [order] = await tx.select().from(orders).where(eq(orders.id, payload.orderId)).for("update");
  if (!order) return invalid("The order does not exist");

  // 2. Is the order still the way the proposal saw it?
  const seen = basedOn.find((row) => row.entity === "order" && row.id === order.id);
  if (!seen) return invalid(`The proposal never looked at order ${order.code}`);
  if (seen.version !== order.version) return stale(`Order ${order.code} changed since the proposal`);
  if (order.status !== "collected") return invalid(`Order ${order.code} was not collected yet`);

  // 3. Add up what we already gave back
  const earlier = await tx.select().from(refunds).where(eq(refunds.orderId, order.id));
  const alreadyRefunded = earlier.reduce((sum, refund) => sum + refund.amountCents, 0);
  if (alreadyRefunded + payload.amountCents > order.totalCents) {
    return invalid("The refund is more than the customer paid");
  }

  // 4. Every check passed: save the refund.
  // The new version makes any other refund proposal for this order stale
  await tx.insert(refunds).values(payload);
  await tx
    .update(orders)
    .set({ version: sql`${orders.version} + 1` })
    .where(eq(orders.id, order.id));
  return { result: "ok" };
}