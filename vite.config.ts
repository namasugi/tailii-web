import solid from "@solidjs/vite-plugin";
import { defineConfig } from "vite";

const gateway = "http://127.0.0.1:47832";

export default defineConfig({
  plugins: [solid()],
  server: {
    proxy: {
      "/ws": { target: gateway, ws: true, changeOrigin: true },
      "/health": { target: gateway, ws: true, changeOrigin: true },
      "/media": { target: gateway, changeOrigin: true },
      "/tunnel": { target: gateway, ws: true, changeOrigin: true },
    },
  },
});
