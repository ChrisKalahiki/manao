import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts", "dashboard/test/**/*.test.{ts,tsx}"],
    globalSetup: ["test/global-setup.ts"],
    environmentMatchGlobs: [["dashboard/**", "happy-dom"]],
  },
});
