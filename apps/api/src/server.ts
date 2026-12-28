import { createDb } from "@storeops/db";
import { buildApp } from "./app.js";

process.loadEnvFile("../../.env");

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is missing from .env");

const app = buildApp(createDb(url, "storeops_api"));

// 3000 is kept free for the web app. 127.0.0.1 means only this computer can connect
await app.listen({ port: 3001, host: "127.0.0.1" });