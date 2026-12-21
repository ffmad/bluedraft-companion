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
  "vu",
  "dac",
  "amp",
  "hi",
  "lo",
  "cnc",
  "dfm",
  "lcd",
  "vfd",
  "crt",
  "cob",
  "xlr",
  "rca",
  "hdmi",
  "sd",
  "imu",
  "gps",
  "nfc",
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
    .replace(/bluedraft/gi, "Bluedraft")
    .replace(/(^|[_\s-])tp(\d+)(?=$|[_\s-])/gi, (_, pre, n) => `${pre}TP-${n}`)
    .replace(/(^|[_\s-])bd(\d{2})(?=$|[_\s-])/gi, (_, pre, n) => `${pre}BD-${n}`);

  const STOPWORDS = new Set(["and", "or", "of", "to", "in", "at", "on", "for"]);
  return cleaned
    .split(/[_\s/]+/)
    .filter(Boolean)
    .map((word, idx) => {
      if (word === "Bluedraft") return "Bluedraft";
      if (word.includes("-") && /^(BD-\d+|TP-\d+|USB-C)$/i.test(word)) return word.toUpperCase();
      if (/^v\d+$/i.test(word)) return word.toLowerCase();
      const lower = word.toLowerCase();
      if (ACRONYMS.has(lower)) return word.toUpperCase();
      if (idx > 0 && STOPWORDS.has(lower)) return lower;
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(" ");
}
