import {locale} from "../i18n";
export { humanizeLabel } from "./labels";

export function fmtNum(v: number | null | undefined, digits = 1, suffix = ""): string {
  return typeof v === "number" && Number.isFinite(v) ? `${v.toLocaleString(locale.value,{minimumFractionDigits:digits, maximumFractionDigits:digits})}${suffix}` : "—";
}

export function formatDuration(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || Number.isNaN(seconds)) return "";
  const s = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) return `${hrs}h ${String(mins).padStart(2, "0")}m`;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function formatTimeAgo(iso: string | null | undefined, nowMs = Date.now()): string {
  if (!iso) return "";
  const ts = Date.parse(iso);
  if (Number.isNaN(ts)) return "";
  const diff = Math.max(0, Math.floor((nowMs - ts) / 1000));
  const r = new Intl.RelativeTimeFormat(locale.value,{numeric:"auto",style:"short"});
  return diff < 60 ? r.format(diff<5?0:-diff,"second") : diff<3600 ? r.format(-Math.floor(diff/60),"minute")
    : diff<86400 ? r.format(-Math.floor(diff/3600),"hour") : r.format(-Math.floor(diff/86400),"day");
}
