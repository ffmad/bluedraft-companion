const ACRONYMS = new Set([
  "bd",
  "pcb",
  "led",
  "usb",
  "usbc",
  "uv",
  "pbr",
  "com",
  "qa",
  "cad",
  "glb",
  "svg",
  "iec",
  "pid",
  "oled",
  "vtol",
  "hq",
  "ui",
  "ai",
  "ble",
  "co2",
  "drc",
  "erc",
  "ecad",
  "rf",
  "swd",
  "fpc",
  "mcu",
  "bom",
  "pnp",
]);
/**
 * Turn technical snake_case / kebab-case IDs into friendly display labels:
 *   "unlock_portafilter" -> "Unlock Portafilter"
 *   "bd01_earbuds_case_v2" -> "BD-01 Earbuds Case v2"
 *   "usb_c_port" -> "USB-C Port"
 */
export function humanizeLabel(raw: string | null | undefined): string {
  if (!raw) return "";
  const cleaned = String(raw)
    .replace(/\.bp\.toml$/i, "")
    .replace(/\.glb$/i, "")
    .replace(/usb_c/gi, "USB-C")
    .replace(/bluedraft/gi, "BlueDraft")
    .replace(/(^|[_\s-])tp(\d+)(?=$|[_\s-])/gi, (_, pre, n) => `${pre}TP-${n}`)
    .replace(/(^|[_\s-])bd(\d{2})(?=$|[_\s-])/gi, (_, pre, n) => `${pre}BD-${n}`);

  return cleaned
    .split(/[_\s/]+/)
    .filter(Boolean)
    .map((word) => {
      if (word === "BlueDraft") return "BlueDraft";
      if (word.includes("-") && /^(BD-\d+|TP-\d+|USB-C)$/i.test(word)) return word.toUpperCase();
      if (/^v\d+$/i.test(word)) return word.toLowerCase();
      const lower = word.toLowerCase();
      if (ACRONYMS.has(lower)) return word.toUpperCase();
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(" ");
}
