import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  build: { sourcemap: false },
  server: {
    host: "0.0.0.0",
    strictPort: true,
    watch: {
      // Verification builds and Python caches are not application source.
      ignored: ['**/.cache/**', '**/.venv/**', '**/data/**', '**/plans/**', '**/.pytest_cache/**', '**/__pycache__/**'],
      // Avoid transforming partially written modules during multi-file edits.
      awaitWriteFinish: { stabilityThreshold: 200, pollInterval: 50 },
    },
    proxy: { '/api': `http://127.0.0.1:${Number(process.env.APP_PORT || 3001) + 100}` },
  },
});
