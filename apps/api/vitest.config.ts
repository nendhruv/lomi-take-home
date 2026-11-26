import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    globalSetup: ["./test/global-setup.ts"],
    // Integration tests share one Postgres database and Redis db: run files serially.
    fileParallelism: false,
    testTimeout: 20_000,
  },
});
