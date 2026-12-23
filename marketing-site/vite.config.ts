import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";

const backendPort = process.env.BACKEND_PORT ?? "3101";

export default defineConfig({
  base: "/",
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  build: { sourcemap: false, outDir: "dist", emptyOutDir: true },
  server: {
    host: "0.0.0.0",
    strictPort: true,
    proxy: {
      "/health": `http://127.0.0.1:${backendPort}`,
    },
  },
});
