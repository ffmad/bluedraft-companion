import { normalizeShaders,projectLook, type Settings } from "../../packages/design-brain/shaders.mjs";

// The GLB stays byte-identical to the engineering proof. Transport only
// versioned, finite values on its inert HTML data element.
export function playerPrefix(prefix:string, settings?:Settings) {
  const marker='id="bd-model"';
  if(!prefix.includes(marker)) throw Error("Missing player model slot.");
  const data=encodeURIComponent(JSON.stringify({version:1,...normalizeShaders(settings)}));
  return prefix.replace(marker,marker+' data-look="'+data+'"');
}
export function playerLook(encoded?:string) {
  if (!encoded) return normalizeShaders();
  const look=projectLook(JSON.parse(decodeURIComponent(encoded)));
  if(!look) throw Error("Unsupported player look.");
  return look;
}
