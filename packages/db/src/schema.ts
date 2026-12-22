import { sql } from "drizzle-orm";
import { check, doublePrecision, pgEnum, pgTable, text, uuid, integer, timestamp, primaryKey } from "drizzle-orm/pg-core";

export const storeStatus = pgEnum("store_status", ["online", "offline"]);

export const stores = pgTable(
  "stores",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    code: text("code").notNull().unique(),
    name: text("name").notNull(),
    city: text("city").notNull(),
    status: storeStatus("status").notNull().default("online"),
    lat: doublePrecision("lat").notNull(),
    lng: doublePrecision("lng").notNull(),
  },
  (t) => [
    check("stores_lat_range", sql`${t.lat} between -90 and 90`),
    check("stores_lng_range", sql`${t.lng} between -180 and 180`),
  ],
);

export const products = pgTable(
  "products",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sku: text("sku").notNull().unique(),
    name: text("name").notNull(),
    priceCents: integer("price_cents").notNull(),
  },
  (t) => [
    check("products_price_non_negative", sql`${t.priceCents} >= 0`),
  ],
);

export const stock = pgTable(
  "stock",
  {
    storeId: uuid("store_id").notNull().references(() => stores.id),
    productId: uuid("product_id").notNull().references(() => products.id),
    onHand: integer("on_hand").notNull().default(0),
    reserved: integer("reserved").notNull().default(0),
    version: integer("version").notNull().default(1),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow()
  },
  (t) => [
    primaryKey({ columns: [t.storeId, t.productId] }),
    check("stock_on_hand_non_negative", sql`${t.onHand} >= 0`),
    check("stock_reserved_non_negative", sql`${t.reserved} >= 0`),
    check("stock_reserved_within_on_hand", sql`${t.onHand} >= ${t.reserved}`),
  ],
);