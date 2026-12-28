import { randomUUID } from "node:crypto";
import { type Db, customers, orderItems, orders, problems, products, proposals, stock, stores } from "@storeops/db";
import type { BasedOn } from "@storeops/shared";
import { and, eq } from "drizzle-orm";

function one<T>(rows: T[]): T {
  const [row] = rows;
  if (!row) throw new Error("Nothing was saved");
  return row;
}

// Every test builds its own small world, so tests can't disturb each other
export async function newWorld(db: Db, { freeAtTarget = 10 } = {}) {
  const store = async (status: "online" | "offline") =>
    one(
      await db
        .insert(stores)
        .values({ code: randomUUID(), name: `Test store (${status})`, city: "Test", status, lat: 0, lng: 0 })
        .returning(),
    );
  const from = await store("offline");
  const to = await store("online");
  const product = one(
    await db.insert(products).values({ sku: randomUUID(), name: "Lamp", priceCents: 1000 }).returning(),
  );
  await db.insert(stock).values([
    { storeId: from.id, productId: product.id, onHand: 10 },
    { storeId: to.id, productId: product.id, onHand: freeAtTarget },
  ]);
  const customer = one(
    await db.insert(customers).values({ name: "Ana", email: `${randomUUID()}@example.com` }).returning(),
  );
  const newProblem = async () =>
    one(await db.insert(problems).values({ type: "store_offline", storeId: from.id, details: {} }).returning());

  const stockAt = async (storeId: string) =>
    one(
      await db
        .select()
        .from(stock)
        .where(and(eq(stock.storeId, storeId), eq(stock.productId, product.id))),
    );

  // An order for 2 lamps, waiting at the offline store
  const newOrder = async () => {
    const order = one(
      await db
        .insert(orders)
        .values({
          code: randomUUID(),
          customerId: customer.id,
          storeId: from.id,
          totalCents: 2000,
          pickupBy: new Date(),
        })
        .returning(),
    );
    await db.insert(orderItems).values({ orderId: order.id, productId: product.id, quantity: 2, unitPriceCents: 1000 });
    const { reserved } = await stockAt(from.id);
    await db
      .update(stock)
      .set({ reserved: reserved + 2 })
      .where(and(eq(stock.storeId, from.id), eq(stock.productId, product.id)));
    return order;
  };

  // A proposal to move one order, with the versions as they are right now. Each one gets its own problem,
  // because Postgres allows only one live proposal per problem
  const proposeMove = async (orderId: string, { evidence = true } = {}) => {
    const seen: BasedOn = [{ entity: "order", id: orderId, version: 1 }];
    for (const row of [await stockAt(from.id), await stockAt(to.id)]) {
      seen.push({ entity: "stock", storeId: row.storeId, productId: row.productId, version: row.version });
    }
    const problem = await newProblem();
    const proposal = one(
      await db
        .insert(proposals)
        .values({
          problemId: problem.id,
          kind: "move_orders",
          payload: { moves: [{ orderId, toStoreId: to.id }] },
          reasoning: "test",
          basedOn: evidence ? seen : [],
        })
        .returning(),
    );
    return proposal.id;
  };

  return { from, to, product, newProblem, stockAt, newOrder, proposeMove };
}
