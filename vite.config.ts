import { readFileSync } from "node:fs";
import solid from "@solidjs/vite-plugin";
import { defineConfig } from "vite";

const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string };

const gateway = "http://127.0.0.1:47832";

export default defineConfig(({ command }) => ({
  plugins: [solid()],
  // 配る画面にだけ自分の版を埋める（動いている Web サーバーの版と違えば読み込み直すため）。
  define: { __TAILII_WEB_VERSION__: command === "build" ? JSON.stringify(version) : "undefined" },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: "ui-vendor", test: /[\\/]node_modules[\\/](?:solid-js|@solidjs|virtua)[\\/]/, priority: 1 },
            { name: "connection", test: /[\\/]src[\\/]protocol[\\/]wsClient\.ts$/ },
          ],
        },
      },
    },
  },
  server: {
    proxy: {
      "/ws": { target: gateway, ws: true, changeOrigin: true },
      "/health": { target: gateway, ws: true, changeOrigin: true },
      "/media": { target: gateway, changeOrigin: true },
      "/tunnel": { target: gateway, ws: true, changeOrigin: true },
    },
  },
}));
