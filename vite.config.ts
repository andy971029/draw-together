import { defineConfig } from "vite";

export default defineConfig({
  root: "client",
  base: "./", // GitHub Pages 放在子路徑下
  build: { outDir: "../dist", emptyOutDir: true },
  server: { proxy: { "/ws": { target: "ws://localhost:3000", ws: true } } },
});
