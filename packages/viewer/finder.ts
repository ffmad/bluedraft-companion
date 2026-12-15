export type Option = {
  label: string;
  secondary?: string;
  hint?: string;
  tags?: string;
  icon: string;
  enter: () => unknown;
  preview?: (on: boolean) => void;
};
export type Finder = () => Option[];
export function command(
  label: string,
  icon: string,
  enter: () => unknown,
  tags = "",
  hint = "",
  secondary = "",
): Option {
  return { label, icon, enter, tags, hint, secondary };
}
export function queryText(value: string) {
  return value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}
/** Search only translated actions and entities currently in the viewport.
 * Exact labels outrank descriptive matches. Punctuation and word order do
 * not matter for mechanical part names (e.g. slider_left, Left Slider). */
export function findCommands(all: Option[], q: string) {
  const whole = queryText(q);
  if (!whole) return all;
  const words = whole.split(" ");
  return all
    .flatMap((item, i) => {
      const label = queryText(item.label),
        extra = queryText([item.tags, item.secondary, item.hint].join(" "));
      let score = whole === label ? 120 : label.startsWith(whole) ? 42 : label.includes(whole) ? 26 : 0;
      for (const word of words) {
        if (label.startsWith(word)) score += 13;
        else if (label.includes(" " + word)) score += 11;
        else if (label.includes(word)) score += 7;
        else if (extra.includes(word)) score += 3;
        else return [];
      }
      return [{ item, score, i }];
    })
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map((x) => x.item);
}
export function isFind(e: KeyboardEvent) {
  return !e.altKey && !e.shiftKey && !!(e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k";
}
