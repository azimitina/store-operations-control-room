import { and, eq, gt, inArray, notExists, sql } from "drizzle-orm";
import { db, url } from "./local-db.js";
import { addSolveProblemJob, startQueue } from "./queue.js";
import { customers, messages, orderItems, orders, problems, products, stock, stores } from "./schema.js";

const boss = await startQueue(url);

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
    const [problem] = await tx
      .insert(problems)
      .values({
        type: "store_offline",
        storeId: store.id,
        details: {
          storeCode: store.code,
          waitingOrderCodes: waitingOrders.map((order) => order.code),
        },
      })
      .returning({ id: problems.id });
    if (!problem) throw new Error("The problem was not saved");

    // 3. Ask the worker to solve it. Same transaction, so there is never a problem without a job
    await addSolveProblemJob(boss, tx, problem.id);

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

// ---- Problem 3: a customer complains about an order they collected ----

const complaints = [
  (product: string) => `Hi, I picked up my order and the ${product} is broken. What can you do about it?`,
  (product: string) => `The ${product} in my order has a big scratch on it. I'd like some money back.`,
  (product: string) => `I got home and the ${product} was missing from my bag. Can you help me?`,
];

async function receiveComplaint() {
  return db.transaction(async (tx) => {
    // Choose one product from a collected order that has no messages yet
    const [item] = await tx
      .select({
        orderId: orders.id,
        orderCode: orders.code,
        storeId: orders.storeId,
        customerId: customers.id,
        customerName: customers.name,
        productName: products.name,
      })
      .from(orders)
      .innerJoin(customers, eq(orders.customerId, customers.id))
      .innerJoin(orderItems, eq(orderItems.orderId, orders.id))
      .innerJoin(products, eq(orderItems.productId, products.id))
      .where(
        and(
          eq(orders.status, "collected"),
          notExists(tx.select().from(messages).where(eq(messages.orderId, orders.id))),
        ),
      )
      .orderBy(sql`random()`)
      .limit(1);
    if (!item) throw new Error("Every collected order already has a complaint. Run the seed to start again");

    const writeComplaint = complaints[Math.floor(Math.random() * complaints.length)];
    if (!writeComplaint) throw new Error("The complaints list is empty");

    // 1. Change the world: the message arrives
    const [message] = await tx
      .insert(messages)
      .values({
        customerId: item.customerId,
        orderId: item.orderId,
        direction: "inbound",
        body: writeComplaint(item.productName.toLowerCase()),
      })
      .returning();
    if (!message) throw new Error("The message was not saved");

    // 2. Record the problem, pointing at the message
    await tx.insert(problems).values({
      type: "customer_complaint",
      storeId: item.storeId,
      orderId: item.orderId,
      messageId: message.id,
      details: { orderCode: item.orderCode },
    });

    return `${item.customerName} complained about order ${item.orderCode}: "${message.body}"`;
  });
}

// ---- Run it: one press of "Peak hour" ----

console.log(await takeStoreOffline());
console.log(await sellOutProduct());
console.log(await receiveComplaint());

const openCount = await db.$count(problems, eq(problems.status, "open"));
console.log(`There are now ${openCount} open problems.`);

await boss.stop();
await db.$client.end();