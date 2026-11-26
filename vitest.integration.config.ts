import { defineConfig } from "vitest/config";
import { resolve } from "node:path";

export default defineConfig({
  resolve: {
    alias: {
      "@": resolve(import.meta.dirname, "apps/web"),
      "server-only": resolve(import.meta.dirname, "apps/web/test/server-only.ts")
    }
  },
  test: {
    fileParallelism: false,
    include: ["apps/**/*.integration.test.ts", "packages/**/*.integration.test.ts"],
    maxWorkers: 1,
    testTimeout: 15_000
  }
});
