import { ref, watch } from "vue";
import catalog from "./messages.json";
import { languageNames, preferredLanguage, type Language } from "./languages";
export { languageNames };
export type { Language };

const messages: Record<string, Partial<Record<Language, string>>> = catalog;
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
  },
  { immediate: true },
);
export function setLanguage(value: Language) {
  locale.value = value;
  try {
    localStorage.setItem("bd_locale", value);
  } catch {}
}
// Lookup keys are the source-language UI strings. Project data never enters this table.
export function tr(key: string, params?: Record<string, number | string>): string {
  const text = messages[key]?.[locale.value] || key;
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
