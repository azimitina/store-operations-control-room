import { and, eq, gt, inArray, sql } from "drizzle-orm";
import { db } from "./local-db.js";
import { orders, problems, products, stock, stores } from "./schema.js";

// ---- Problem 1: a store goes offline while customers have orders waiting there ----

async function takeStoreOffline() {
  return db.transaction(async (tx) => {
    // Choose one online store at random, and lock its row until we finish
    const [store] = await tx
      .select()
      .from(stores)
      .where(eq(stores.status, "online"))
      .orderBy(sql`random()`)
      .limit(1)
      .for("update");
    if (!store) throw new Error("Every store is already offline. Run the seed to start again");

    // Find the orders that are stuck there
    const waitingOrders = await tx
      .select({ code: orders.code })
      .from(orders)
      .where(and(eq(orders.storeId, store.id), inArray(orders.status, ["placed", "ready"])))
      .orderBy(orders.code);

    // 1. Change the world
    await tx.update(stores).set({ status: "offline" }).where(eq(stores.id, store.id));

    // 2. Record the problem
    await tx.insert(problems).values({
      type: "store_offline",
      storeId: store.id,
      details: {
        storeCode: store.code,
        waitingOrderCodes: waitingOrders.map((order) => order.code),
      },
    });

    return `${store.name} (${store.code}) is offline with ${waitingOrders.length} orders waiting.`;
  });
}

// ---- Problem 2: walk-in customers buy every unit that isn't reserved ----

async function sellOutProduct() {
  return db.transaction(async (tx) => {
    // Choose one product at one online store that still has units to sell, and lock that stock row
    const [item] = await tx
      .select({
        storeId: stock.storeId,
        productId: stock.productId,
        onHand: stock.onHand,
        reserved: stock.reserved,
        storeCode: stores.code,
        storeName: stores.name,
        sku: products.sku,
        productName: products.name,
      })
      .from(stock)
      .innerJoin(stores, eq(stock.storeId, stores.id))
      .innerJoin(products, eq(stock.productId, products.id))
      .where(and(eq(stores.status, "online"), gt(stock.onHand, stock.reserved)))
      .orderBy(sql`random()`)
      .limit(1)
      .for("update", { of: stock });
    if (!item) throw new Error("No online store has anything left to sell. Run the seed to start again");

    const unitsSold = item.onHand - item.reserved;

    // 1. Change the world: only the reserved units are left, and the version goes up
    await tx
      .update(stock)
      .set({
        onHand: item.reserved,
        version: sql`${stock.version} + 1`,
        updatedAt: new Date(),
      })
      .where(and(eq(stock.storeId, item.storeId), eq(stock.productId, item.productId)));

    // 2. Record the problem
    await tx.insert(problems).values({
      type: "out_of_stock",
      storeId: item.storeId,
      details: {
        storeCode: item.storeCode,
        sku: item.sku,
        unitsSold,
        unitsReserved: item.reserved,
      },
    });

    return `${item.productName} (${item.sku}) sold out at ${item.storeName}: ${unitsSold} sold, ${item.reserved} kept for orders.`;
  });
}

// ---- Run it ----

console.log(await takeStoreOffline());
console.log(await sellOutProduct());

const openCount = await db.$count(problems, eq(problems.status, "open"));
console.log(`There are now ${openCount} open problems.`);

await db.$client.end();