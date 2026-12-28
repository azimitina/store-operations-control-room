import { sql } from "drizzle-orm";
import { bigint, check, doublePrecision, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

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

export const orderStatus = pgEnum("order_status", ["placed", "ready", "collected", "cancelled"]);

export const customers = pgTable("customers", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
});

export const orders = pgTable(
  "orders",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    code: text("code").notNull().unique(),
    customerId: uuid("customer_id").notNull().references(() => customers.id),
    storeId: uuid("store_id").notNull().references(() => stores.id),
    status: orderStatus("status").notNull().default("placed"),
    totalCents: integer("total_cents").notNull(),
    pickupBy: timestamp("pickup_by", { withTimezone: true }).notNull(),
    version: integer("version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("orders_total_non_negative", sql`${t.totalCents} >= 0`),
  ],
);

export const orderItems = pgTable(
  "order_items",
  {
    orderId: uuid("order_id").notNull().references(() => orders.id),
    productId: uuid("product_id").notNull().references(() => products.id),
    quantity: integer("quantity").notNull(),
    unitPriceCents: integer("unit_price_cents").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.orderId, t.productId] }),
    check("order_items_quantity_positive", sql`${t.quantity} > 0`),
    check("order_items_unit_price_non_negative", sql`${t.unitPriceCents} >= 0`),
  ],
);

export const refunds = pgTable(
  "refunds",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    orderId: uuid("order_id").notNull().references(() => orders.id),
    amountCents: integer("amount_cents").notNull(),
    reason: text("reason").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check("refunds_amount_positive", sql`${t.amountCents} > 0`),
  ],
);

export const messageDirection = pgEnum("message_direction", ["inbound", "outbound"]);
export const messageStatus = pgEnum("message_status", ["new", "answered"]);

export const messages = pgTable("messages", {
  id: uuid("id").primaryKey().defaultRandom(),
  customerId: uuid("customer_id").notNull().references(() => customers.id),
  orderId: uuid("order_id").references(() => orders.id),
  direction: messageDirection("direction").notNull(),
  body: text("body").notNull(),
  status: messageStatus("status").notNull().default("new"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const problemType = pgEnum("problem_type", ["store_offline", "out_of_stock", "customer_complaint"]);
export const problemStatus = pgEnum("problem_status", ["open", "resolved"]);

export const problems = pgTable("problems", {
  id: uuid("id").primaryKey().defaultRandom(),
  type: problemType("type").notNull(),
  storeId: uuid("store_id").references(() => stores.id),
  orderId: uuid("order_id").references(() => orders.id),
  messageId: uuid("message_id").references(() => messages.id),
  status: problemStatus("status").notNull().default("open"),
  details: jsonb("details").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const proposalKind = pgEnum("proposal_kind", ["move_orders", "refund", "reply"]);
export const proposalStatus = pgEnum("proposal_status", ["proposed", "approved", "applied", "failed", "rejected", "withdrawn"]);

export const proposals = pgTable(
  "proposals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    problemId: uuid("problem_id").notNull().references(() => problems.id),
    kind: proposalKind("kind").notNull(),
    payload: jsonb("payload").notNull(),
    reasoning: text("reasoning").notNull(),
    basedOn: jsonb("based_on").notNull(),
    status: proposalStatus("status").notNull().default("proposed"),
    decidedBy: text("decided_by"),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // One live proposal of each kind per problem. After a rejected, withdrawn or failed one, a new one is welcome
    uniqueIndex("proposals_one_live_per_problem")
      .on(t.problemId, t.kind)
      .where(sql`${t.status} in ('proposed', 'approved', 'applied')`),
  ],
);

export const outboxKind = pgEnum("outbox_kind", ["send_customer_reply", "notify_store"]);
export const outboxStatus = pgEnum("outbox_status", ["pending", "sent", "failed"]);

export const outbox = pgTable("outbox", {
  id: uuid("id").primaryKey().defaultRandom(),
  proposalId: uuid("proposal_id").notNull().references(() => proposals.id),
  kind: outboxKind("kind").notNull(),
  payload: jsonb("payload").notNull(),
  idempotencyKey: text("idempotency_key").notNull().unique(),
  status: outboxStatus("status").notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  sentAt: timestamp("sent_at", { withTimezone: true }),
});

export const auditLog = pgTable("audit_log", {
  id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
  at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  actor: text("actor").notNull(),
  event: text("event").notNull(),
  entityType: text("entity_type").notNull(),
  entityId: text("entity_id").notNull(),
  data: jsonb("data").notNull(),
});

export const userRole = pgEnum("user_role", ["viewer", "operator", "manager"]);

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  role: userRole("role").notNull(),
  // Only a fingerprint of the token. The token itself is never saved
  tokenHash: text("token_hash").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
