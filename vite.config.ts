import { readFileSync } from "node:fs";
import solid from "@solidjs/vite-plugin";
import { defineConfig } from "vite";

const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string };

const gateway = "http://127.0.0.1:47832";

export default defineConfig(({ command }) => ({
  plugins: [solid()],
  // 配る画面にだけ自分の版を埋める（動いている Web サーバーの版と違えば読み込み直すため）。
  define: { __TAILII_WEB_VERSION__: command === "build" ? JSON.stringify(version) : "undefined" },
  server: {
    proxy: {
      "/ws": { target: gateway, ws: true, changeOrigin: true },
      "/health": { target: gateway, ws: true, changeOrigin: true },
      "/media": { target: gateway, changeOrigin: true },
      "/tunnel": { target: gateway, ws: true, changeOrigin: true },
    },
  },
}));
