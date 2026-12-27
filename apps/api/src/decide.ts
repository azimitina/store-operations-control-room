import { auditLog, type Db, proposals, type Tx } from "@storeops/db";
import { basedOn, proposalAction } from "@storeops/shared";
import { and, eq } from "drizzle-orm";
import type { User } from "./auth.js";
import { moveOrders } from "./move-orders.js";
import type { Outcome } from "./outcome.js";
import { refundOrder } from "./refund.js";
import { replyToCustomer } from "./reply.js";
import { mayApprove, mayReject } from "./roles.js";

export type Decision =
  | { result: "done"; status: string }
  | { result: "not_found" }
  | { result: "forbidden" }
  | { result: "already_decided"; status: string }
  | { result: "refused"; status: "withdrawn" | "failed"; reason: string };

// Moves a proposal out of "proposed". Of many clicks at the same moment, only one gets the row back
async function claim(tx: Tx, id: string, status: "approved" | "rejected", actor: string) {
  // The check and the change are one statement, so of two clicks only one can win
  const [proposal] = await tx
    .update(proposals)
    .set({ status, decidedBy: actor, decidedAt: new Date() })
    .where(and(eq(proposals.id, id), eq(proposals.status, "proposed")))
    .returning();
  return proposal;
}

// The claim changed nothing. Find out why, so the person gets a clear answer
async function explainLostClaim(tx: Tx, id: string): Promise<Decision> {
  const [current] = await tx.select().from(proposals).where(eq(proposals.id, id));
  return current ? { result: "already_decided", status: current.status } : { result: "not_found" };
}

async function writeAudit(tx: Tx, actor: string, id: string, event: string, data: object = {}) {
  await tx.insert(auditLog).values({ actor, event, entityType: "proposal", entityId: id, data });
}

export async function rejectProposal(db: Db, id: string, user: User): Promise<Decision> {
  if (!mayReject(user.role)) return { result: "forbidden" };
  const actor = `user:${user.id}`;

  return db.transaction(async (tx) => {
    const proposal = await claim(tx, id, "rejected", actor);
    if (!proposal) return explainLostClaim(tx, id);

    // Same transaction: a decision is never saved without its audit row
    await writeAudit(tx, actor, id, "proposal.rejected");
    return { result: "done", status: "rejected" };
  });
}

export async function approveProposal(db: Db, id: string, user: User): Promise<Decision> {
  const actor = `user:${user.id}`;

  return db.transaction(async (tx) => {
    // 0. May this person approve this kind of proposal? The kind never changes, so no lock is needed
    const [found] = await tx.select({ kind: proposals.kind }).from(proposals).where(eq(proposals.id, id));
    if (!found) return { result: "not_found" };
    if (!mayApprove(user.role, found.kind)) return { result: "forbidden" };

    // 1. Only one click wins
    const proposal = await claim(tx, id, "approved", actor);
    if (!proposal) return explainLostClaim(tx, id);
    await writeAudit(tx, actor, id, "proposal.approved");

    // 2. Check it against the world as it is now, and make the change if it still fits
    const outcome = await applyAction(tx, proposal);

    // 3. Save how it ended. Everything commits together, or not at all
    if (outcome.result === "ok") {
      await tx.update(proposals).set({ status: "applied" }).where(eq(proposals.id, id));
      await writeAudit(tx, "system", id, "proposal.applied");
      return { result: "done", status: "applied" };
    }

    const status = outcome.result === "stale" ? "withdrawn" : "failed";
    await tx.update(proposals).set({ status }).where(eq(proposals.id, id));
    await writeAudit(tx, "system", id, `proposal.${status}`, { reason: outcome.reason });
    return { result: "refused", status, reason: outcome.reason };
  });
}

async function applyAction(tx: Tx, proposal: typeof proposals.$inferSelect): Promise<Outcome> {
  // Postgres doesn't check the shape of JSON, so check it again here before trusting it
  const action = proposalAction.safeParse({ kind: proposal.kind, payload: proposal.payload });
  const seen = basedOn.safeParse(proposal.basedOn);
  if (!action.success || !seen.success) {
    return { result: "invalid", reason: "The proposal doesn't have the right shape" };
  }

  switch (action.data.kind) {
    case "move_orders":
      return moveOrders(tx, action.data.payload, seen.data);
    case "refund":
      return refundOrder(tx, action.data.payload, seen.data);
    case "reply":
      return replyToCustomer(tx, action.data.payload, proposal.id);
  }
}