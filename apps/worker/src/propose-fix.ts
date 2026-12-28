import { orderItems, orders, products, proposals, stock, stores } from "@storeops/db";
import { basedOn, type BasedOn, proposalAction } from "@storeops/shared";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { type Run, stockKey, ToolError } from "./run.js";

export const proposeFixInput = z.strictObject({
  moves: z
    .array(
      z.strictObject({
        orderCode: z.string().describe("The order to move, for example NL-1001"),
        toStoreCode: z.string().describe("The online store that takes it, for example MAD01"),
      }),
    )
    .min(1),
  reasoning: z
    .string()
    .min(1)
    .describe("Two or three short sentences for the manager who decides: why these stores, and which orders you left out"),
});

// The only tool that writes. It saves a proposal, and a person decides
export async function proposeFix(run: Run, input: z.infer<typeof proposeFixInput>) {
  if (run.proposalId) throw new ToolError("You already saved a proposal for this problem");

  const orderCodes = input.moves.map((move) => move.orderCode);
  if (new Set(orderCodes).size !== orderCodes.length) throw new ToolError("The same order is listed twice");

  // ---- 1. Turn Claude's codes into database rows ----

  const orderRows = await run.db.select().from(orders).where(inArray(orders.code, orderCodes));
  const storeRows = await run.db
    .select()
    .from(stores)
    .where(inArray(stores.code, input.moves.map((move) => move.toStoreCode)));
  const items = await run.db
    .select({ orderId: orderItems.orderId, productId: orderItems.productId, sku: products.sku, quantity: orderItems.quantity })
    .from(orderItems)
    .innerJoin(products, eq(orderItems.productId, products.id))
    .where(inArray(orderItems.orderId, orderRows.map((order) => order.id)));

  // ---- 2. Check every move, and collect the versions that Claude saw ----

  const moves: { orderId: string; toStoreId: string }[] = [];
  const evidence = new Map<string, BasedOn[number]>();
  const needed = new Map<string, { storeId: string; storeCode: string; productId: string; sku: string; quantity: number }>();

  const addEvidence = (key: string, lookFirst: string) => {
    const row = run.seen.get(key);
    if (!row) throw new ToolError(lookFirst);
    evidence.set(key, row);
  };

  for (const move of input.moves) {
    const order = orderRows.find((row) => row.code === move.orderCode);
    if (!order || order.storeId !== run.offlineStoreId || (order.status !== "placed" && order.status !== "ready")) {
      throw new ToolError(`Order ${move.orderCode} is not waiting at the offline store`);
    }
    const store = storeRows.find((row) => row.code === move.toStoreCode);
    if (!store || store.status !== "online") {
      throw new ToolError(`${move.toStoreCode} is not an online store`);
    }

    moves.push({ orderId: order.id, toStoreId: store.id });
    addEvidence(order.id, `Look at order ${order.code} with get_waiting_orders first`);

    for (const item of items.filter((row) => row.orderId === order.id)) {
      const key = stockKey(store.id, item.productId);
      const lookFirst = `Look for ${item.sku} with find_stores_with_stock first`;
      addEvidence(key, lookFirst);
      addEvidence(stockKey(run.offlineStoreId, item.productId), lookFirst);

      // Two orders can go to the same store, so add up what they need together
      const before = needed.get(key)?.quantity ?? 0;
      needed.set(key, {
        storeId: store.id,
        storeCode: store.code,
        productId: item.productId,
        sku: item.sku,
        quantity: before + item.quantity,
      });
    }
  }

  for (const need of needed.values()) {
    const [row] = await run.db
      .select()
      .from(stock)
      .where(and(eq(stock.storeId, need.storeId), eq(stock.productId, need.productId)));
    const free = row ? row.onHand - row.reserved : 0;
    if (free < need.quantity) {
      throw new ToolError(`${need.storeCode} has ${free} free units of ${need.sku}, but these orders need ${need.quantity}`);
    }
  }

  // ---- 3. Save it. The status is always "proposed", because Postgres refuses anything else from the agent ----

  const action = proposalAction.parse({ kind: "move_orders", payload: { moves } });
  const [saved] = await run.db
    .insert(proposals)
    .values({
      problemId: run.problemId,
      kind: action.kind,
      payload: action.payload,
      reasoning: input.reasoning,
      basedOn: basedOn.parse([...evidence.values()]),
    })
    // Postgres allows one live proposal per problem. If another run was faster, nothing is saved here
    .onConflictDoNothing()
    .returning({ id: proposals.id });
  if (!saved) throw new ToolError("Another run already saved a proposal for this problem, so stop here");

  run.proposalId = saved.id;
  return "Saved. A person will now approve or reject it.";
}
