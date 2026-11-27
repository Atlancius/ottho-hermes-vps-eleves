import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Le serveur du cockpit (apps/gateway) écoute en local sur 8787.
// "^/c/" est une expression régulière : un simple "/c" capterait aussi /console.
const proxy = {
  "/api": { target: "http://127.0.0.1:8787", changeOrigin: false, ws: true },
  "^/c/": { target: "http://127.0.0.1:8787", changeOrigin: false, ws: true },
};

export default defineConfig({
  base: "/",
  plugins: [react()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
    target: "es2020",
  },
  server: { port: 5173, strictPort: true, proxy },
  preview: { port: 4173, proxy },
});
