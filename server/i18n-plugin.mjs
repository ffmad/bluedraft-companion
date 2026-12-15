import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const LOCALE_PREFIX = "virtual:i18n-locale/";
export const RESOLVED_LOCALE_PREFIX = "\0" + LOCALE_PREFIX;
const MESSAGES_PATH = fileURLToPath(new URL("../src/i18n/messages.json", import.meta.url));

/**
 * Splits src/i18n/messages.json (all locales combined) into per-locale virtual ES modules
 * so English loads zero translation bytes and non-English locales fetch only their active language.
 */
export function i18nLocaleSplit() {
  let cache = null;
  function loadMessages() {
    const stat = fs.statSync(MESSAGES_PATH);
    if (!cache || cache.mtimeMs !== stat.mtimeMs) {
      cache = {
        mtimeMs: stat.mtimeMs,
        raw: JSON.parse(fs.readFileSync(MESSAGES_PATH, "utf8")),
      };
    }
    return cache.raw;
  }
  return {
    name: "bluedraft-i18n-locale-split",
    resolveId(id) {
      if (id.startsWith(LOCALE_PREFIX)) return RESOLVED_LOCALE_PREFIX + id.slice(LOCALE_PREFIX.length);
      return null;
    },
    load(id) {
      if (!id.startsWith(RESOLVED_LOCALE_PREFIX)) return null;
      const lang = id.slice(RESOLVED_LOCALE_PREFIX.length);
      const raw = loadMessages();
      const dict = {};
      for (const [key, translations] of Object.entries(raw)) {
        const val = translations?.[lang];
        if (typeof val === "string" && val && val !== key) {
          dict[key] = val;
        }
      }
      this.addWatchFile(MESSAGES_PATH);
      return `export default ${JSON.stringify(dict)};`;
    },
    handleHotUpdate(ctx) {
      if (path.resolve(ctx.file) !== path.resolve(MESSAGES_PATH)) return;
      cache = null;
      const affected = [];
      for (const mod of ctx.server.moduleGraph.idToModuleMap.values()) {
        if (mod.id?.startsWith(RESOLVED_LOCALE_PREFIX)) {
          ctx.server.moduleGraph.invalidateModule(mod);
          affected.push(mod);
        }
      }
      return affected;
    },
  };
}
