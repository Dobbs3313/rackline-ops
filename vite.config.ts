import { defineConfig } from "vitest/config";
import { viteSingleFile } from "vite-plugin-singlefile";

// One self-contained dist/index.html that works from file:// with no network.
export default defineConfig({
  base: "./",
  plugins: [viteSingleFile()],
  build: { target: "es2022", assetsInlineLimit: 100_000_000, cssCodeSplit: false },
  test: { environment: "node", include: ["src/**/*.test.ts"] },
});
