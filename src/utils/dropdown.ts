import { watch, type Ref } from "vue";

// Size against the visible viewport, including a mobile keyboard or zoomed page.
export function dropdownPlacement(
  anchor: Pick<DOMRect, "left" | "right" | "bottom" | "top" | "width">,
  content: { width: number; height: number },
  screen: { width: number; height: number; offsetLeft: number; offsetTop: number },
  alignEnd: boolean,
) {
  const left = screen.offsetLeft + 8,
    top = screen.offsetTop + 8;
  const bottom = top + screen.height - 16;
  const width = Math.min(Math.max(content.width, anchor.width), screen.width - 16);
  const x = Math.max(left, Math.min(alignEnd ? anchor.right - width : anchor.left, left + screen.width - 16 - width));
  const below = bottom - anchor.bottom - 6,
    above = anchor.top - top - 6;
  const up = below < content.height && above > below;
  const height = Math.max(0, Math.min(up ? above : below, content.height));
  return { left: x, top: up ? anchor.top - height - 6 : anchor.bottom + 6, width, height };
}

const fold = (s: string) => s.normalize("NFKD").replace(/\p{M}/gu, "").trim().toLowerCase();

export function matchingOptions<T extends { label: string }>(options: readonly T[], query: string) {
  const words = fold(query).split(/\s+/);
  if (!words[0]) return options;
  return options.filter((option) => {
    const label = fold(option.label);
    return words.every((word) => label.includes(word));
  });
}

export function prefixIndex(labels: string[], query: string, start: number) {
  const prefix = fold(query);
  for (let n = 0; n < labels.length; n++) {
    const i = (start + n) % labels.length;
    if (fold(labels[i]).startsWith(prefix)) return i;
  }
  return -1;
}

// Install listeners only for the visible surface. Do not steal focus on an outside click.
export function useDismiss(open: Ref<boolean>, trigger: Ref<HTMLElement | null>, panel: Ref<HTMLElement | null>) {
  watch(open, (visible, _, cleanup) => {
    if (!visible) return;
    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };
    const outside = (e: Event) => {
      if (!trigger.value?.contains(e.target as Node) && !panel.value?.contains(e.target as Node)) open.value = false;
    };
    document.addEventListener("pointerdown", outside, options);
    document.addEventListener("focusin", outside, options);
    document.addEventListener(
      "keydown",
      (e) => {
        if (e.key !== "Escape" || e.isComposing) return;
        e.preventDefault();
        e.stopPropagation();
        open.value = false;
        trigger.value?.focus({ preventScroll: true });
      },
      options,
    );
    cleanup(() => controller.abort());
  });
}
