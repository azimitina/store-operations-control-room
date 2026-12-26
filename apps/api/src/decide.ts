import { auditLog, type Db, proposals } from "@storeops/db";
import { and, eq } from "drizzle-orm";

export type Decision =
  | { result: "done"; status: string }
  | { result: "not_found" }
  | { result: "already_decided"; status: string };

export async function rejectProposal(db: Db, id: string, actor: string): Promise<Decision> {
  return db.transaction(async (tx) => {
    // The check and the change are one statement, so of two clicks only one can win
    const [rejected] = await tx
      .update(proposals)
      .set({ status: "rejected", decidedBy: actor, decidedAt: new Date() })
      .where(and(eq(proposals.id, id), eq(proposals.status, "proposed")))
      .returning();

    if (!rejected) {
      // Nothing changed. Find out why, so the person gets a clear answer
      const [current] = await tx.select().from(proposals).where(eq(proposals.id, id));
      return current ? { result: "already_decided", status: current.status } : { result: "not_found" };
    }

    // Same transaction: a decision is never saved without its audit row
    await tx.insert(auditLog).values({
      actor,
      event: "proposal.rejected",
      entityType: "proposal",
      entityId: id,
      data: {},
    });
    return { result: "done", status: rejected.status };
  });
}