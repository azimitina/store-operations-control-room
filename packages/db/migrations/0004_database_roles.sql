-- Roles belong to the whole Postgres server, not to one database, so they may already exist
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'storeops_api') THEN
    CREATE ROLE storeops_api NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'storeops_agent') THEN
    CREATE ROLE storeops_agent NOLOGIN;
  END IF;
END $$;
--> statement-breakpoint
GRANT USAGE ON SCHEMA public TO storeops_api, storeops_agent;
--> statement-breakpoint

-- The API reads everything, and changes only what an approval can change
GRANT SELECT ON ALL TABLES IN SCHEMA public TO storeops_api;
--> statement-breakpoint
GRANT UPDATE ON orders, stock, proposals, messages, outbox TO storeops_api;
--> statement-breakpoint
-- audit_log is only in this list: the API can add a line, but never change or delete one
GRANT INSERT ON refunds, messages, outbox, audit_log TO storeops_api;
--> statement-breakpoint
-- Locking a store row needs the right to update at least one column, so give the least important one
GRANT UPDATE (city) ON stores TO storeops_api;
--> statement-breakpoint

-- The AI reads what it needs to think, and writes only proposals
GRANT SELECT ON stores, products, stock, orders, order_items, refunds, messages, problems, proposals TO storeops_agent;
--> statement-breakpoint
-- It sees a customer's name, but not their email
GRANT SELECT (id, name) ON customers TO storeops_agent;
--> statement-breakpoint
GRANT INSERT ON proposals TO storeops_agent;
--> statement-breakpoint

-- Without this, the AI could insert a proposal that says it is already approved
ALTER TABLE proposals ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY api_all ON proposals TO storeops_api USING (true) WITH CHECK (true);
--> statement-breakpoint
CREATE POLICY agent_read ON proposals FOR SELECT TO storeops_agent USING (true);
--> statement-breakpoint
CREATE POLICY agent_propose ON proposals FOR INSERT TO storeops_agent
  WITH CHECK (status = 'proposed' AND decided_by IS NULL AND decided_at IS NULL);
