# Data model

Postgres is the single source of truth. The database enforces what it can (keys, foreign keys,
CHECK constraints, enums, permissions). The API enforces rules that span rows, inside transactions.

## Principles

- **Version columns** go on data that changes often and that decisions are based on (`stock`, `orders`).
  Every update does `version = version + 1` and checks `WHERE version = <seen>` (optimistic locking).
- **Money is integer cents.** Never floats.
- **Copy values that are part of a historical record** (`order_items.unit_price_cents`).
- **The agent only writes proposals.** Its database role cannot modify stores, stock, orders or refunds.
- **Changes inside the database** happen in the approval transaction. **Anything that leaves the database**
  (emails, notifications) goes through the outbox.
- **The audit log is append-only.** The app role may INSERT, never UPDATE or DELETE.

## Group 1: stores, products, stock

| Table | Columns | Constraints |
| --- | --- | --- |
| `stores` | `id`, `code`, `name`, `city`, `status` (online \| offline), `lat`, `lng` | `code` UNIQUE |
| `products` | `id`, `sku`, `name`, `price_cents` | `sku` UNIQUE, `price_cents >= 0` |
| `stock` | `store_id`, `product_id`, `on_hand`, `reserved`, `version`, `updated_at` | PK (`store_id`, `product_id`), FKs, `on_hand >= 0`, `reserved >= 0`, `reserved <= on_hand` |

Available = `on_hand - reserved`. This is the number the agent uses.

## Group 2: orders and messages

| Table | Columns | Constraints |
| --- | --- | --- |
| `customers` | `id`, `name`, `email` | `email` UNIQUE |
| `orders` | `id`, `code`, `customer_id`, `store_id`, `status`, `total_cents`, `pickup_by`, `version`, `created_at` | `code` UNIQUE, FKs, `total_cents >= 0`, `status` enum |
| `order_items` | `order_id`, `product_id`, `quantity`, `unit_price_cents` | PK (`order_id`, `product_id`), FKs, `quantity > 0`, `unit_price_cents >= 0` |
| `refunds` | `id`, `order_id`, `amount_cents`, `reason`, `created_at` | FK, `amount_cents > 0` |
| `messages` | `id`, `customer_id`, `order_id` (optional), `direction` (inbound \| outbound), `body`, `status` (new \| answered), `created_at` | FKs |

Order states: `placed → ready → collected`, and `placed | ready → cancelled`. The enum limits the values;
the API limits the transitions.

Moving an order = one transaction: change `orders.store_id`, `stock.reserved - n` at the old store,
`stock.reserved + n` at the new store, all version-checked.

`stock.reserved` is a stored copy of the sum of active order items at that store. A test checks they always match.

Total refunds per order must not exceed `orders.total_cents`. Enforced in the API: lock the order with
`SELECT … FOR UPDATE`, sum existing refunds, refuse if over, insert.

`messages.body` is untrusted input (prompt injection). It can be read by the agent; it can never approve anything.

## Group 3: problems, proposals, outbox, audit log

| Table | Columns | Constraints |
| --- | --- | --- |
| `problems` | `id`, `type` (store_offline \| out_of_stock \| customer_complaint), `store_id`, `order_id`, `message_id`, `status` (open \| resolved), `details` (JSON), `created_at` | optional FKs |
| `proposals` | `id`, `problem_id`, `kind` (move_orders \| refund \| reply), `payload` (JSON, schema-validated), `reasoning`, `based_on` (JSON list of entity + version seen), `status`, `decided_by`, `decided_at`, `created_at` | FK, `status` enum |
| `outbox` | `id`, `proposal_id`, `kind` (send_customer_reply \| notify_store), `payload` (JSON), `idempotency_key`, `status` (pending \| sent \| failed), `attempts`, `created_at`, `sent_at` | FK, `idempotency_key` UNIQUE |
| `audit_log` | `id` (ever-increasing), `at`, `actor` (agent \| user:&lt;id&gt; \| system), `event`, `entity_type`, `entity_id`, `data` (JSON) | append-only by permissions |

Proposal states: `proposed → approved → applied | failed`, `proposed → rejected`, `proposed → withdrawn` (stale).

Approval transaction:
1. `UPDATE proposals SET status = 'approved' … WHERE id = $1 AND status = 'proposed'` (only one click wins).
2. Check every version in `based_on`. If any changed: mark `withdrawn`, stop.
3. Apply the changes (move reservations, update orders, insert refunds).
4. Set the proposal to `applied`.
5. Insert `audit_log` rows and any `outbox` rows.
6. Commit. All or nothing.
