import { createDb } from "@storeops/db";
import { buildApp } from "../src/app.js";
import { testUrl } from "./test-db.js";

// The API with the same limited rights as the real one, so the tests notice a missing right
export function testApp() {
  const apiDb = createDb(testUrl, "storeops_api");
  const app = buildApp(apiDb, { logger: false });
  app.addHook("onClose", () => apiDb.$client.end());
  return app;
}
