import { createDb } from "@storeops/db";
import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { mainUrl, testUrl } from "./test-db.js";

// Runs once before all tests: a fresh, empty database with the real migrations
export default async function setup() {
  const main = createDb(mainUrl);
  await main.execute(sql`drop database if exists store_ops_test with (force)`);
  await main.execute(sql`create database store_ops_test`);
  await main.$client.end();

  const test = createDb(testUrl);
  await migrate(test, { migrationsFolder: "../../packages/db/migrations" });
  await test.$client.end();
}