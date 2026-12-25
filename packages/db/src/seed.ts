import { drizzle } from "drizzle-orm/node-postgres";
import { cities } from "./cities.js";
import { stores } from "./schema.js";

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
  await tx.delete(stores);
  await tx.insert(stores).values(storeRows);
});

const existing = await db.$count(stores);
console.log(`I have ${existing} stores and want ${STORE_COUNT}.`);

await db.$client.end();