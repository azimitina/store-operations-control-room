import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "./local-db.js";
import { orders, problems, stores } from "./schema.js";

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

// ---- Run it ----

console.log(await takeStoreOffline());

const openCount = await db.$count(problems, eq(problems.status, "open"));
console.log(`There are now ${openCount} open problems.`);

await db.$client.end();