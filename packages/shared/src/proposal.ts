import { z } from "zod";

// ---- What the proposal wants to do: one shape per kind ----

const moveOrders = z.strictObject({
  kind: z.literal("move_orders"),
  payload: z.strictObject({
    moves: z.array(z.strictObject({ orderId: z.uuid(), toStoreId: z.uuid() })).min(1),
  }),
});

const refund = z.strictObject({
  kind: z.literal("refund"),
  payload: z.strictObject({
    orderId: z.uuid(),
    amountCents: z.int().positive(),
    reason: z.string().min(1),
  }),
});

const reply = z.strictObject({
  kind: z.literal("reply"),
  payload: z.strictObject({ messageId: z.uuid(), body: z.string().min(1).max(2000) }),
});

export const proposalAction = z.discriminatedUnion("kind", [moveOrders, refund, reply]);
export type ProposalAction = z.infer<typeof proposalAction>;

// ---- What the proposal was based on: every row it looked at, and the version it saw ----

export const basedOn = z.array(
  z.discriminatedUnion("entity", [
    z.strictObject({ entity: z.literal("order"), id: z.uuid(), version: z.int() }),
    z.strictObject({
      entity: z.literal("stock"),
      storeId: z.uuid(),
      productId: z.uuid(),
      version: z.int(),
    }),
  ]),
);
export type BasedOn = z.infer<typeof basedOn>;