import { drizzle } from "drizzle-orm/node-postgres";
import { cities } from "./cities.js";
import { productList } from "./product-list.js";
import { products, stock, stores } from "./schema.js";

process.loadEnvFile("../../.env");

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is missing from .env");

const STORE_COUNT = Number(process.env.STORE_COUNT ?? 20);

const db = drizzle(url);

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

await db.transaction(async (tx) => {
  // Delete stock first: it points at stores and products
  await tx.delete(stock);
  await tx.delete(stores);
  await tx.delete(products);

  const newStores = await tx.insert(stores).values(storeRows).returning();
  const newProducts = await tx.insert(products).values(productList).returning();

  // One row for every store and product pair
  const stockRows = newStores.flatMap((store, s) =>
    newProducts.map((product, p) => ({
      storeId: store.id,
      productId: product.id,
      onHand: 5 + ((s * 7 + p * 3) % 16),
    })),
  );
  await tx.insert(stock).values(stockRows);
});

const storeCount = await db.$count(stores);
const productCount = await db.$count(products);
const stockCount = await db.$count(stock);
console.log(`I have ${storeCount} stores and want ${STORE_COUNT}.`);
console.log(`I have ${productCount} products.`);
console.log(`I have ${stockCount} stock rows.`);

await db.$client.end();