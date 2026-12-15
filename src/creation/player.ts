import { createApp } from "vue";
import { playerLook } from "../shaders/playerLook.ts";
import Player from "../CreationPlayer.vue";

// All playback input is one verified, self-contained GLB. Keep the bytes
// out of executable JavaScript and release the text node after decoding.
const data = document.getElementById("bd-model")!;
const raw = atob(data.textContent!);
data.remove();
const bytes = new Uint8Array(raw.length);
for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
// Share these bytes between the cover and film without refetching a large blob.
createApp(Player, { source: bytes.buffer, look:playerLook(data.dataset.look), preview:data.dataset.preview==="1" }).mount("#player");
