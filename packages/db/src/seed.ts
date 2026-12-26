import { drizzle } from "drizzle-orm/node-postgres";
import { cities } from "./cities.js";
import { firstNames, lastNames } from "./customer-names.js";
import { productList } from "./product-list.js";
import { customers, products, stock, stores } from "./schema.js";

process.loadEnvFile("../../.env");

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is missing from .env");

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

// ---- 2. Save: everything here happens together, or not at all ----

await db.transaction(async (tx) => {
  // Delete stock first: it points at stores and products
  await tx.delete(stock);
  await tx.delete(stores);
  await tx.delete(products);
  await tx.delete(customers);

  const newStores = await tx.insert(stores).values(storeRows).returning();
  const newProducts = await tx.insert(products).values(productList).returning();
  await tx.insert(customers).values(customerRows);

  // One row for every store and product pair. Needs the new ids, so it stays in here
  const stockRows = newStores.flatMap((store, s) =>
    newProducts.map((product, p) => ({
      storeId: store.id,
      productId: product.id,
      onHand: 5 + ((s * 7 + p * 3) % 16),
    })),
  );
  await tx.insert(stock).values(stockRows);
});

// ---- 3. Check: count what we have ----

const storeCount = await db.$count(stores);
const productCount = await db.$count(products);
const stockCount = await db.$count(stock);
const customerCount = await db.$count(customers);
console.log(`I have ${storeCount} stores and want ${STORE_COUNT}.`);
console.log(`I have ${productCount} products.`);
console.log(`I have ${stockCount} stock rows.`);
console.log(`I have ${customerCount} customers.`);

await db.$client.end();