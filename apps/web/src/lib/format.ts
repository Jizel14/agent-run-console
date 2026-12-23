import type { Run } from "./api";

export function money(micros: number | null, currency: string): string {
  if (micros === null) return "unknown";
  const amount = micros / 1_000_000;
  const digits = amount !== 0 && Math.abs(amount) < 1 ? 4 : 2;
  return new Intl.NumberFormat("en-US", { style: "currency", currency, minimumFractionDigits: digits, maximumFractionDigits: digits }).format(amount);
}

/** A total with unpriced steps is a lower bound and says so. */
export function runCost({ cost }: Run): string {
  if (cost.knownMicros === null) return "unknown";
  return (cost.unpricedSteps > 0 ? "≥ " : "") + money(cost.knownMicros, cost.currency);
}

export function duration(ms: number | null): string {
  if (ms === null) return "–";
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;
  return `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;
}

export const count = (n: number) => n.toLocaleString("en-US");

export const when = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", second: "2-digit" });

// Control, format (bidi overrides, zero width) and tag characters. Newline and tab stay.
const INVISIBLE = /(?![\n\t])[\p{Cc}\p{Cf}\u2028\u2029]/gu;

/** Makes characters that could hide or reorder text visible to the reviewer. */
export const visible = (text: string) =>
  text.replace(INVISIBLE, (c) => `⟨U+${c.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}⟩`);

export const asText = (value: unknown) => visible(typeof value === "string" ? value : JSON.stringify(value, null, 2));
