import { queryText } from "../../packages/viewer/finder.ts";

// Keep numeric ratios intact while accepting reordered project names.
const words = (s: string) =>
  queryText(
    s
      .normalize("NFKC")
      .replace(
        /(\d+(?:\.\d+)?)\s*[:∶]\s*(\d+)/gu,
        (_, w: string, h: string) => " ratio" + w.replace(".", "d") + "x" + h + "end ",
      ),
  );

export function sceneMatch(input: string) {
  const terms = words(input).split(" ");
  if (!terms[0]) return (_value: string) => true;
  return (candidate: string) => {
    const text = words(candidate);
    return terms.every((word) => text.includes(word));
  };
}
