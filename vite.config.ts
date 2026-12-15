import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import { creationPlayer } from "./server/film-player.mjs";
import { i18nLocaleSplit, RESOLVED_LOCALE_PREFIX } from "./server/i18n-plugin.mjs";

export default defineConfig({
  plugins: [vue(), creationPlayer(), i18nLocaleSplit()],
  resolve: { alias: { "@bluedraft": fileURLToPath(new URL("./packages", import.meta.url)) } },
  server: {
    host: "127.0.0.1",
    port: 5177,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:4177",
        changeOrigin: false,
      },
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2022",
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.startsWith(RESOLVED_LOCALE_PREFIX)) {
            return `locale-${id.slice(RESOLVED_LOCALE_PREFIX.length).toLowerCase()}`;
          }
          if (id.includes("node_modules/three")) return "vendor-three";
          if (id.includes("node_modules/vue") || id.includes("node_modules/@vue")) return "vendor-vue";
          return undefined;
        },
      },
    },
  },
});
