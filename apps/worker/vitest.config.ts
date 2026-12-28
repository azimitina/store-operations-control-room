import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // The same empty test database that the API tests use
    globalSetup: "../api/test/global-setup.ts",
    fileParallelism: false,
  },
});
