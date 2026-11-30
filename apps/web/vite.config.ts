import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { "@": path.resolve(import.meta.dirname, "src") },
  },
  server: {
    // Same paths as nginx in production: api :3000, agents :8000 (uv run uvicorn …).
    proxy: { "/api": "http://localhost:3000", "/agent": "http://localhost:8000" },
  },
});
