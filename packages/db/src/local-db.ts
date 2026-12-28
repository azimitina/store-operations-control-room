import { createDb } from "./client.js";

process.loadEnvFile("../../.env");

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) throw new Error("DATABASE_URL is missing from .env");
export const url = databaseUrl;

// Scripts that use this file change or delete data, so they must never run on a real database
const host = new URL(url).hostname;
if (host !== "localhost" && host !== "127.0.0.1") {
  throw new Error(`Refusing to connect to "${host}": this script only runs on a local database`);
}

export const db = createDb(url);

// The same database, but with only the rights of the AI
export const agentDb = createDb(url, "storeops_agent");