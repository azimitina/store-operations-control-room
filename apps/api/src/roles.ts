import type { proposals, users } from "@storeops/db";

type Role = (typeof users.$inferSelect)["role"];
type Kind = (typeof proposals.$inferSelect)["kind"];

// Who may approve what. Refunds give money away, so only a manager can approve them
const approvers: Record<Kind, Role[]> = {
  move_orders: ["operator", "manager"],
  reply: ["operator", "manager"],
  refund: ["manager"],
};

export const mayApprove = (role: Role, kind: Kind) => approvers[kind].includes(role);

// Rejecting changes nothing in the stores, so everyone except a viewer may do it
export const mayReject = (role: Role) => role !== "viewer";
