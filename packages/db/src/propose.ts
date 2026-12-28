import { basedOn, proposalAction, type BasedOn } from "@storeops/shared";
import { and, asc, eq, inArray, notExists } from "drizzle-orm";
import { agentDb as db } from "./local-db.js";
import { orderItems, orders, problems, proposals, stock, stores } from "./schema.js";

// Stands in for the AI until phase 3: plain code that writes a move_orders proposal.
// It uses the rights of the AI, so Postgres refuses anything except reading and proposing.

const id = await db.transaction(
  async (tx) => {
    // 1. Find a store that is offline and has no proposal waiting or applied
    const [problem] = await tx
      .select()
      .from(problems)
      .where(
        and(
          eq(problems.type, "store_offline"),
          eq(problems.status, "open"),
          notExists(
            tx
              .select()
              .from(proposals)
              .where(
                and(
                  eq(proposals.problemId, problems.id),
                  inArray(proposals.status, ["proposed", "approved", "applied"]),
                ),
              ),
          ),
        ),
      )
      .orderBy(asc(problems.createdAt))
      .limit(1);
    if (!problem?.storeId) throw new Error("No offline store needs a proposal. Run db:simulate first");

    const [offline] = await tx.select().from(stores).where(eq(stores.id, problem.storeId));
    if (!offline) throw new Error("The offline store was not found");

    // 2. Read everything the decision depends on
    const waiting = await tx
      .select()
      .from(orders)
      .where(and(eq(orders.storeId, offline.id), inArray(orders.status, ["placed", "ready"])))
      .orderBy(orders.pickupBy);
    if (waiting.length === 0) throw new Error("No orders are waiting at that store");

    const items = await tx
      .select()
      .from(orderItems)
      .where(inArray(orderItems.orderId, waiting.map((order) => order.id)));
    const stockRows = await tx.select().from(stock);

    const online = await tx.select().from(stores).where(eq(stores.status, "online"));
    // Close enough for choosing a store: straight-line distance on the map
    const distance = (s: typeof offline) => Math.hypot(s.lat - offline.lat, s.lng - offline.lng);
    online.sort((a, b) => distance(a) - distance(b));

    // 3. Give each order to the nearest store that has all of its items
    const key = (storeId: string, productId: string) => `${storeId}/${productId}`;
    const stockByKey = new Map(stockRows.map((row) => [key(row.storeId, row.productId), row]));
    const free = new Map(stockRows.map((row) => [key(row.storeId, row.productId), row.onHand - row.reserved]));

    const moves: { orderId: string; toStoreId: string }[] = [];
    const seen = new Map<string, BasedOn[number]>();
    const saw = (storeId: string, productId: string) => {
      const row = stockByKey.get(key(storeId, productId));
      if (!row) throw new Error("A stock row is missing");
      seen.set(key(storeId, productId), { entity: "stock", storeId, productId, version: row.version });
    };

    for (const order of waiting) {
      const needs = items.filter((item) => item.orderId === order.id);
      const target = online.find((store) =>
        needs.every((item) => (free.get(key(store.id, item.productId)) ?? 0) >= item.quantity),
      );
      if (!target) continue; // No store can take this order, so leave it out

      moves.push({ orderId: order.id, toStoreId: target.id });
      seen.set(order.id, { entity: "order", id: order.id, version: order.version });
      for (const item of needs) {
        const k = key(target.id, item.productId);
        free.set(k, (free.get(k) ?? 0) - item.quantity); // the next order can't use these units
        saw(offline.id, item.productId);
        saw(target.id, item.productId);
      }
    }

    // 4. Check the shape, then save. parse throws if anything is wrong
    const action = proposalAction.parse({ kind: "move_orders", payload: { moves } });
    const [saved] = await tx
      .insert(proposals)
      .values({
        problemId: problem.id,
        kind: action.kind,
        payload: action.payload,
        reasoning: `${offline.name} is offline. Move ${moves.length} of ${waiting.length} waiting orders to the nearest store with stock.`,
        basedOn: basedOn.parse([...seen.values()]),
      })
      .returning();
    if (!saved) throw new Error("The proposal was not saved");

    console.log(saved.reasoning);
    return saved.id;
  },
  // Every read sees the same moment in time, so the versions belong together
  { isolationLevel: "repeatable read" },
);

console.log(`Proposal ${id} is waiting for a decision.`);

await db.$client.end();