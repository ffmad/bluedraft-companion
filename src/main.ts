import { createApp } from "vue";
import App from "./App.vue";
import "./style.css";
import "./companion.css";

// Auto-recover if an open tab tries to load a superseded hashed chunk after a rebuild
window.addEventListener("vite:preloadError", () => {
  window.location.reload();
});

createApp(App).mount("#app");
