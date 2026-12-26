import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { cities } from "./cities.js";
import { firstNames, lastNames } from "./customer-names.js";
import { productList } from "./product-list.js";
import { randomUUID } from "node:crypto";
import { customers, orderItems, orders, products, stock, stores } from "./schema.js";

process.loadEnvFile("../../.env");

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is missing from .env");

// This script deletes everything, so it must never run on a real database
const host = new URL(url).hostname;
if (host !== "localhost" && host !== "127.0.0.1") {
  throw new Error(`Refusing to seed "${host}": this script only runs on a local database`);
}

const STORE_COUNT = Number(process.env.STORE_COUNT ?? 20);

const db = drizzle(url);

// ---- 1. Prepare: no database needed ----

const storeRows = Array.from({ length: STORE_COUNT }, (_, i) => {
  const place = cities[i % cities.length];
  if (!place) throw new Error("The cities list is empty");
  const number = Math.floor(i / cities.length) + 1;

  return {
    code: `${place.prefix}${String(number).padStart(2, "0")}`,
    name: `Northline ${place.city} ${number}`,
    city: place.city,
    lat: place.lat,
    lng: place.lng,
  };
});

const customerRows = firstNames.flatMap((first) =>
  lastNames.map((last) => ({
    name: `${first} ${last}`,
    email: `${first}.${last}@example.com`.toLowerCase(),
  })),
);

// Takes item number i from a list, starting again at the top when it runs out
function pick<T>(list: readonly T[], i: number): T {
  const item = list[i % list.length];
  if (item === undefined) throw new Error("Cannot pick from an empty list");
  return item;
}

const ORDERS_PER_STORE = 5;
const statuses = ["placed", "placed", "ready", "collected", "cancelled"] as const;
const DAY = 24 * 60 * 60 * 1000; // one day in milliseconds

// ---- 2. Save: everything here happens together, or not at all ----

await db.transaction(async (tx) => {
  // Delete the rows that point at others first, then the rows they point at
  await tx.delete(orderItems);
  await tx.delete(orders);
  await tx.delete(stock);
  await tx.delete(stores);
  await tx.delete(products);
  await tx.delete(customers);

  const newStores = await tx.insert(stores).values(storeRows).returning();
  const newProducts = await tx.insert(products).values(productList).returning();
  const newCustomers = await tx.insert(customers).values(customerRows).returning();

  // One row for every store and product pair. Needs the new ids, so it stays in here
  const stockRows = newStores.flatMap((store, s) =>
    newProducts.map((product, p) => ({
      storeId: store.id,
      productId: product.id,
      onHand: 5 + ((s * 7 + p * 3) % 16),
    })),
  );
  await tx.insert(stock).values(stockRows);

  const plans = newStores.flatMap((store, s) =>
    Array.from({ length: ORDERS_PER_STORE }, (_, o) => {
      const n = s * ORDERS_PER_STORE + o; // 0, 1, 2… across all stores
      const id = randomUUID();
      const first = pick(newProducts, s + o * 2);
      const second = pick(newProducts, s + o * 2 + 1);

      const items = [
        { orderId: id, productId: first.id, quantity: 1, unitPriceCents: first.priceCents },
        { orderId: id, productId: second.id, quantity: 2, unitPriceCents: second.priceCents },
      ];

      const order = {
        id,
        code: `NL-${1001 + n}`,
        customerId: pick(newCustomers, n).id,
        storeId: store.id,
        status: pick(statuses, o),
        totalCents: items.reduce((sum, item) => sum + item.quantity * item.unitPriceCents, 0),
        pickupBy: new Date(Date.now() + (o + 1) * DAY),
      };

      return { order, items };
    }),
  );
  await tx.insert(orders).values(plans.map((plan) => plan.order));
  await tx.insert(orderItems).values(plans.flatMap((plan) => plan.items));

    // Hold the stock for every order that hasn't been picked up yet
    for (const { order, items } of plans) {
      const isWaiting = order.status === "placed" || order.status === "ready";
      if (!isWaiting) continue;
  
      for (const item of items) {
        await tx
          .update(stock)
          .set({ reserved: sql`${stock.reserved} + ${item.quantity}` })
          .where(and(eq(stock.storeId, order.storeId), eq(stock.productId, item.productId)));
      }
    }
});

// ---- 3. Check: count what we have ----

const storeCount = await db.$count(stores);
const productCount = await db.$count(products);
const stockCount = await db.$count(stock);
const customerCount = await db.$count(customers);
const ordersCount = await db.$count(orders);
const orderItemsCount = await db.$count(orderItems);

console.log(`I have ${storeCount} stores and want ${STORE_COUNT}.`);
console.log(`I have ${productCount} products.`);
console.log(`I have ${stockCount} stock rows.`);
console.log(`I have ${customerCount} customers.`);
console.log(`I have ${ordersCount} orders.`);
console.log(`I have ${orderItemsCount} orderItems.`);

await db.$client.end();