import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vite";
import { electrobunViteAliases } from "./.hutch/devkit/api/config/electrobun-vite.ts";

const root = fileURLToPath(new URL(".", import.meta.url));

// `vite` (dev:ui) serves the UI with the fixture-backed mock Api; `vite build --mode app` builds it for the
// Electrobun window with the RPC Api (see src/ui/api/index.ts).
export default defineConfig({
  root: "src/ui",
  base: "./",
  plugins: [vue(), tailwindcss()],
  resolve: {
    alias: [
      { find: "@", replacement: fileURLToPath(new URL("./src/ui", import.meta.url)) },
      // electrobun/view comes from the devkit `electrobun sync` makes (Electrobun 2.x).
      ...electrobunViteAliases(fileURLToPath(new URL("./.hutch/devkit", import.meta.url))),
    ],
  },
  build: { outDir: "../../dist/ui", emptyOutDir: true },
  server: { port: 5173, fs: { allow: [root] } },
});
