process.loadEnvFile("../../.env");

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is missing from .env");

// The tests drop and rebuild a database, so they must never run anywhere but here
const host = new URL(url).hostname;
if (host !== "localhost" && host !== "127.0.0.1") {
  throw new Error(`Refusing to run tests on "${host}": they only run on a local database`);
}

export const mainUrl = url;

// Tests get their own database, so they never touch your seeded one
const separate = new URL(url);
separate.pathname = "/store_ops_test";
export const testUrl = separate.href;