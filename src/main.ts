import { createApp } from "vue";
import App from "./App.vue";
import "./style.css";
import "./companion.css";
import "./workbench.css";

// Auto-recover if an open tab tries to load a superseded hashed chunk after a rebuild
window.addEventListener("vite:preloadError", () => {
  window.location.reload();
});

createApp(App).mount("#app");

if (
  import.meta.env.PROD &&
  typeof navigator !== "undefined" &&
  "serviceWorker" in navigator &&
  window.isSecureContext
) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {
      // Non-fatal on plain-HTTP LAN hosts where service workers are disallowed
    });
  });
}
