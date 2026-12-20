import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

const src = (p: string) => fileURLToPath(new URL(`./packages/${p}/src/index.ts`, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@equat/core": src("core"),
      "@equat/reader": src("reader"),
      "@equat/writer": src("writer"),
      "@equat/maplibre": src("maplibre")
    }
  },
  test: { include: ["test/**/*.test.ts"], testTimeout: 60000 }
});
