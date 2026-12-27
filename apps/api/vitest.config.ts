import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globalSetup: "./test/global-setup.ts",
    // The sender takes every waiting note in the database, so test files can't run side by side
    fileParallelism: false,
  },
});
