import { ref, shallowRef, watch } from "vue";
import { languageNames, preferredLanguage, type Language } from "./languages";
export { languageNames };
export type { Language };

const loadedBundles = shallowRef<Partial<Record<Language, Record<string, string>>>>({});
const inflight = new Map<Language, Promise<void>>();

function loadLocaleChunk(lang: Language): Promise<{ default: Record<string, string> }> | null {
  switch (lang) {
    case "en":
      return null;
    case "fr":
      return import("virtual:i18n-locale/fr");
    case "de":
      return import("virtual:i18n-locale/de");
    case "es":
      return import("virtual:i18n-locale/es");
    case "it":
      return import("virtual:i18n-locale/it");
    case "pt-BR":
      return import("virtual:i18n-locale/pt-BR");
    case "zh-Hans":
      return import("virtual:i18n-locale/zh-Hans");
    case "zh-Hant":
      return import("virtual:i18n-locale/zh-Hant");
    case "ja":
      return import("virtual:i18n-locale/ja");
    case "ko":
      return import("virtual:i18n-locale/ko");
    default:
      return null;
  }
}

export function ensureLocale(lang: Language): Promise<void> {
  if (lang === "en" || loadedBundles.value[lang]) return Promise.resolve();
  const pending = inflight.get(lang);
  if (pending) return pending;
  const loader = loadLocaleChunk(lang);
  if (!loader) return Promise.resolve();
  const promise = loader
    .then((mod) => {
      loadedBundles.value = { ...loadedBundles.value, [lang]: mod.default || {} };
    })
    .catch(() => {})
    .finally(() => {
      inflight.delete(lang);
    });
  inflight.set(lang, promise);
  return promise;
}

function readPreference() {
  try {
    return localStorage.getItem("bd_locale");
  } catch {
    return null;
  }
}
export const locale = ref(
  preferredLanguage(
    readPreference(),
    typeof navigator === "undefined" ? [] : navigator.languages || [navigator.language],
  ),
);
watch(
  locale,
  (value) => {
    if (typeof document !== "undefined") document.documentElement.lang = value;
    void ensureLocale(value);
  },
  { immediate: true },
);
export function setLanguage(value: Language) {
  locale.value = value;
  void ensureLocale(value);
  try {
    localStorage.setItem("bd_locale", value);
  } catch {}
}
// Lookup keys are the source-language UI strings. Project data never enters this table.
export function tr(key: string, params?: Record<string, number | string>): string {
  const lang = locale.value;
  const text = lang === "en" ? key : loadedBundles.value[lang]?.[key] || key;
  return params ? text.replace(/\{(\w+)\}/g, (m, id) => String(params[id] ?? m)) : text;
}
export function numberLabel(value: number, precision = 1) {
  return new Intl.NumberFormat(locale.value, { maximumFractionDigits: precision }).format(value);
}

// Translate only the fixed detail vocabulary from the local build monitor.
// User notes and the verbatim event log stay in their original language.
const detailLabels: Record<string, string> = {
  "ref(s)": "Reference images",
  "trace(s)": "Traces",
  "diff(s)": "Comparisons",
  "GLB(s)": "GLB",
  "render(s)": "Renders",
  seq: "Sequences",
};
export function stageDetail(detail: string): string {
  return (detail || "")
    .split(" · ")
    .map((part) => {
      const match = /^(\d+) (.+)$/.exec(part);
      if (!match) return tr(part === "PASS" ? "passed" : part === "FAIL" ? "failed" : part);
      const [, count, label] = match;
      return numberLabel(Number(count)) + " " + tr(detailLabels[label] || label);
    })
    .join(" · ");
}
