import type Anthropic from "@anthropic-ai/sdk";
import { customers, type Db, orderItems, orders, products, stock, stores } from "@storeops/db";
import { and, asc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { proposeFix, proposeFixInput } from "./propose-fix.js";
import { type Run, stockKey, ToolError } from "./run.js";

// ---- Tool 1: which orders are stuck at a store? ----

const waitingOrdersInput = z.strictObject({
  storeCode: z.string().describe("The code of the store, for example MAD01"),
});

async function getWaitingOrders(run: Run, input: z.infer<typeof waitingOrdersInput>) {
  const store = await findStore(run.db, input.storeCode);

  const rows = await run.db
    .select({
      id: orders.id,
      version: orders.version,
      code: orders.code,
      status: orders.status,
      pickupBy: orders.pickupBy,
      customer: customers.name,
    })
    .from(orders)
    .innerJoin(customers, eq(orders.customerId, customers.id))
    .where(and(eq(orders.storeId, store.id), inArray(orders.status, ["placed", "ready"])))
    .orderBy(asc(orders.pickupBy));

  const items = await run.db
    .select({ orderId: orderItems.orderId, sku: products.sku, name: products.name, quantity: orderItems.quantity })
    .from(orderItems)
    .innerJoin(products, eq(orderItems.productId, products.id))
    .where(inArray(orderItems.orderId, rows.map((order) => order.id)));

  for (const order of rows) {
    run.seen.set(order.id, { entity: "order", id: order.id, version: order.version });
  }

  // Claude gets short codes, not database ids: fewer tokens, and fewer chances to copy one wrong
  return rows.map((order) => ({
    orderCode: order.code,
    status: order.status,
    pickupBy: order.pickupBy,
    customer: order.customer,
    items: items
      .filter((item) => item.orderId === order.id)
      .map(({ sku, name, quantity }) => ({ sku, name, quantity })),
  }));
}

// ---- Tool 2: which other stores have these products? ----

const storesWithStockInput = z.strictObject({
  nearStoreCode: z.string().describe("Measure the distance from this store, for example MAD01"),
  skus: z.array(z.string()).min(1).describe("The products to look for, for example LAMP-01"),
});

async function findStoresWithStock(run: Run, input: z.infer<typeof storesWithStockInput>) {
  const near = await findStore(run.db, input.nearStoreCode);

  const rows = await run.db
    .select({ store: stores, stock, sku: products.sku })
    .from(stock)
    .innerJoin(stores, eq(stock.storeId, stores.id))
    .innerJoin(products, eq(stock.productId, products.id))
    .where(inArray(products.sku, input.skus))
    .orderBy(asc(products.sku));

  const unknown = input.skus.filter((sku) => !rows.some((row) => row.sku === sku));
  if (unknown.length > 0) throw new ToolError(`No product has the code ${unknown.join(", ")}`);

  const found = new Map<string, { storeCode: string; name: string; distanceKm: number; free: Record<string, number> }>();
  for (const row of rows) {
    // Also remember the stock of the offline store, because moving an order changes both stores
    run.seen.set(stockKey(row.store.id, row.stock.productId), {
      entity: "stock",
      storeId: row.store.id,
      productId: row.stock.productId,
      version: row.stock.version,
    });
    if (row.store.id === near.id || row.store.status !== "online") continue;

    const store = found.get(row.store.id) ?? {
      storeCode: row.store.code,
      name: row.store.name,
      distanceKm: distanceKm(near, row.store),
      free: {},
    };
    store.free[row.sku] = row.stock.onHand - row.stock.reserved;
    found.set(row.store.id, store);
  }
  return [...found.values()].sort((a, b) => a.distanceKm - b.distanceKm);
}

// ---- The list that Claude sees: a name, when to use it, and the shape of the input ----

export const toolDefinitions: Anthropic.Tool[] = [
  {
    name: "get_waiting_orders",
    description:
      "Lists the orders that customers have not collected yet at one store, with their products and pickup deadline. The most urgent order comes first.",
    input_schema: toInputSchema(waitingOrdersInput),
  },
  {
    name: "find_stores_with_stock",
    description:
      "Lists every online store, nearest first, with how many free units it has of each product you ask for. Free units are not reserved for another order.",
    input_schema: toInputSchema(storesWithStockInput),
  },
  {
    name: "propose_fix",
    description:
      "Saves your plan for moving the waiting orders to other stores. A person approves or rejects it, so nothing moves yet. Use it once, when your plan is complete. A store must have enough free units of every product in an order.",
    input_schema: toInputSchema(proposeFixInput),
  },
];

// ---- What your program does when Claude asks for a tool ----

export async function runTool(run: Run, name: string, input: unknown): Promise<unknown> {
  switch (name) {
    case "get_waiting_orders":
      return getWaitingOrders(run, waitingOrdersInput.parse(input));
    case "find_stores_with_stock":
      return findStoresWithStock(run, storesWithStockInput.parse(input));
    case "propose_fix":
      return proposeFix(run, proposeFixInput.parse(input));
    default:
      throw new ToolError(`There is no tool called ${name}`);
  }
}

// ---- Helpers ----

function toInputSchema(schema: z.ZodType) {
  return z.toJSONSchema(schema) as Anthropic.Tool.InputSchema;
}

async function findStore(db: Db, code: string) {
  const [store] = await db.select().from(stores).where(eq(stores.code, code));
  if (!store) throw new ToolError(`No store has the code ${code}`);
  return store;
}

// Straight line over the surface of the Earth (the haversine formula), in whole km
function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }) {
  const rad = (degrees: number) => (degrees * Math.PI) / 180;
  const h =
    Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return Math.round(2 * 6371 * Math.asin(Math.sqrt(h)));
}
