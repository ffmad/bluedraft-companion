export const languageNames = {
  en: "English",
  fr: "Français",
  de: "Deutsch",
  es: "Español",
  it: "Italiano",
  "pt-BR": "Português (Brasil)",
  "zh-Hans": "简体中文",
  "zh-Hant": "繁體中文",
  ja: "日本語",
  ko: "한국어",
};
export type Language = keyof typeof languageNames;
export function preferredLanguage(saved: string | null, languages: readonly string[]): Language {
  if (saved && Object.hasOwn(languageNames, saved)) return saved as Language;
  for (const raw of languages) {
    const base = raw.toLowerCase().split("-")[0];
    if (base === "zh")
      return /-Hant\b/i.test(raw) || (!/-Hans\b/i.test(raw) && /-(TW|HK|MO)\b/i.test(raw)) ? "zh-Hant" : "zh-Hans";
    if (base === "pt") return "pt-BR";
    if (Object.hasOwn(languageNames, base)) return base as Language;
  }
  return "en";
}
