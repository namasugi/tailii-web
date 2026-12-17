import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import solid from "@solidjs/vite-plugin";
import { defineConfig } from "vite";

const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8")) as { version: string };
const buildId = `${version}-${randomBytes(4).toString("hex")}`;

const gateway = "http://127.0.0.1:47832";

export default defineConfig(({ command }) => ({
  plugins: [
    solid(),
    {
      name: "tailii-build-id",
      apply: "build",
      generateBundle() {
        this.emitFile({ type: "asset", fileName: "build-id.txt", source: `${buildId}\n` });
      },
    },
  ],
  // 配る画面にだけ自分の版・ビルド識別子を埋める（PWA を含め更新時に即座に読み込み直すため）。
  define: {
    __TAILII_WEB_VERSION__: command === "build" ? JSON.stringify(version) : "undefined",
    __TAILII_WEB_BUILD_ID__: command === "build" ? JSON.stringify(buildId) : "undefined",
  },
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
