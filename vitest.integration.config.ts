import { defineConfig } from "vitest/config";
import { resolve } from "node:path";

export default defineConfig({
  // The apps compile JSX themselves (tsconfig "preserve"); tests that render a page need it compiled.
  oxc: { jsx: { runtime: "automatic" } },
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
    // M12f: refuses any connection that leaves this machine, so no test can contact BMW.
    setupFiles: ["packages/integrations/test/setup-network-guard.ts"],
    testTimeout: 15_000
  }
});
