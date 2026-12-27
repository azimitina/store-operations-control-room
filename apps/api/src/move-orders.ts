import { orderItems, orders, stock, stores, type Tx } from "@storeops/db";
import type { BasedOn, ProposalAction } from "@storeops/shared";
import { and, asc, eq, inArray, or, sql } from "drizzle-orm";

type MoveOrders = Extract<ProposalAction, { kind: "move_orders" }>["payload"];

// ok: the change was made. stale: the world changed. invalid: the proposal itself is wrong
export type Outcome = { result: "ok" } | { result: "stale" | "invalid"; reason: string };

const stale = (reason: string): Outcome => ({ result: "stale", reason });
const invalid = (reason: string): Outcome => ({ result: "invalid", reason });
const stockKey = (storeId: string, productId: string) => `${storeId}/${productId}`;

// Checks everything first and changes things only at the end, so a refusal never leaves half a move behind
export async function moveOrders(tx: Tx, payload: MoveOrders, basedOn: BasedOn): Promise<Outcome> {
  const targetByOrder = new Map(payload.moves.map((move) => [move.orderId, move.toStoreId]));
  if (targetByOrder.size !== payload.moves.length) return invalid("The same order is listed twice");
  const orderIds = [...targetByOrder.keys()];
  const targetIds = [...new Set(targetByOrder.values())];

  // ---- 1. Lock every row we need, always in the same order, so two approvals never wait for each other forever ----

  const targets = await tx
    .select()
    .from(stores)
    .where(inArray(stores.id, targetIds))
    .orderBy(asc(stores.id))
    .for("share");
  if (targets.length !== targetIds.length) return invalid("A target store does not exist");

  const orderRows = await tx
    .select()
    .from(orders)
    .where(inArray(orders.id, orderIds))
    .orderBy(asc(orders.id))
    .for("update");
  if (orderRows.length !== orderIds.length) return invalid("An order does not exist");

  const items = await tx.select().from(orderItems).where(inArray(orderItems.orderId, orderIds));

  // How much "reserved" goes up or down in each stock row
  const changes = new Map<string, { storeId: string; productId: string; amount: number }>();
  const addChange = (storeId: string, productId: string, amount: number) => {
    const key = stockKey(storeId, productId);
    const before = changes.get(key)?.amount ?? 0;
    changes.set(key, { storeId, productId, amount: before + amount });
  };
  for (const order of orderRows) {
    const toStoreId = targetByOrder.get(order.id);
    if (!toStoreId) throw new Error("An order lost its target store");
    if (toStoreId === order.storeId) return stale(`Order ${order.code} is already at that store`);

    for (const item of items.filter((row) => row.orderId === order.id)) {
      addChange(order.storeId, item.productId, -item.quantity);
      addChange(toStoreId, item.productId, item.quantity);
    }
  }
  if (changes.size === 0) return invalid("These orders have no items");

  const stockRows = await tx
    .select()
    .from(stock)
    .where(
      or(
        ...[...changes.values()].map((change) =>
          and(eq(stock.storeId, change.storeId), eq(stock.productId, change.productId)),
        ),
      ),
    )
    .orderBy(asc(stock.storeId), asc(stock.productId))
    .for("update");
  if (stockRows.length !== changes.size) return invalid("A store does not sell one of these products");

  // ---- 2. Compare each row with the version the proposal saw ----

  const seen = new Map(
    basedOn.map((row) => [row.entity === "order" ? row.id : stockKey(row.storeId, row.productId), row.version]),
  );

  for (const order of orderRows) {
    const version = seen.get(order.id);
    if (version === undefined) return invalid(`The proposal never looked at order ${order.code}`);
    if (version !== order.version) return stale(`Order ${order.code} changed since the proposal`);
    if (order.status !== "placed" && order.status !== "ready") {
      return stale(`Order ${order.code} is already ${order.status}`);
    }
  }

  for (const row of stockRows) {
    const key = stockKey(row.storeId, row.productId);
    const version = seen.get(key);
    if (version === undefined) return invalid("The proposal never looked at some of the stock it needs");
    if (version !== row.version) return stale("Stock changed since the proposal");

    // Same version, but the sums don't fit: the proposal was wrong from the start
    const amount = changes.get(key)?.amount ?? 0;
    if (row.reserved + amount > row.onHand) return invalid("There is not enough stock for this move");
  }

  // Stores have no version column, so check the one thing that matters
  const closed = targets.find((store) => store.status !== "online");
  if (closed) return stale(`${closed.name} is offline now`);

  // ---- 3. Every check passed: make the change ----

  for (const order of orderRows) {
    await tx
      .update(orders)
      .set({ storeId: targetByOrder.get(order.id), version: sql`${orders.version} + 1` })
      .where(eq(orders.id, order.id));
  }
  for (const { storeId, productId, amount } of changes.values()) {
    await tx
      .update(stock)
      .set({
        reserved: sql`${stock.reserved} + ${amount}`,
        version: sql`${stock.version} + 1`,
        updatedAt: new Date(),
      })
      .where(and(eq(stock.storeId, storeId), eq(stock.productId, productId)));
  }
  return { result: "ok" };
}