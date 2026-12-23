import { defineConfig } from "vitest/config";

// Tauri expects a fixed dev port and ignores its own env vars in the bundler.
export default defineConfig({
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: "127.0.0.1",
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
  // pdf.js must not be pre-bundled by the dev server; its worker is
  // loaded via the ?url asset import (and the library is dynamic-imported),
  // which dev pre-bundling misresolves on macOS ("Failed to resolve import
  // pdfjs-dist/build/pdf.worker.min.mjs?url" / internal server error).
  optimizeDeps: {
    exclude: ["pdfjs-dist"],
  },
  envPrefix: ["VITE_", "TAURI_ENV_*"],
  build: {
    target:
      process.env.TAURI_ENV_PLATFORM === "windows" ? "chrome105" : "safari14",
    minify: !process.env.TAURI_ENV_DEBUG ? "esbuild" : false,
    sourcemap: !!process.env.TAURI_ENV_DEBUG,
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
  },
});
