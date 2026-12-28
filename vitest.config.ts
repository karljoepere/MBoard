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
    passWithNoTests: false,
    // M12f: refuses any connection that leaves this machine, so no test can contact BMW.
    setupFiles: ["packages/integrations/test/setup-network-guard.ts"]
  }
});
