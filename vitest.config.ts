import { defineConfig } from "vitest/config";
import { resolve } from "node:path";

export default defineConfig({
  resolve: {
    alias: {
      "server-only": resolve(import.meta.dirname, "apps/web/test/server-only.ts")
    }
  },
  test: {
    coverage: {
      enabled: false
    },
    exclude: ["**/*.integration.test.ts", "**/node_modules/**"],
    include: ["apps/**/*.test.ts", "packages/**/*.test.ts", "scripts/**/*.test.ts"],
    passWithNoTests: false
  }
});
