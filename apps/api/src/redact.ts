// Removes secret-looking values before anything is stored. Pattern based, so it can miss.
// The patterns follow mcp-warden's redact.py, so both tools hide the same things.

const SECRET_KEY = /pass(word|wd)?$|passwd|password|secret|token|api[_-]?key|authorization|cookie|private[_-]?key|credential/i;

const SECRET_VALUE = new RegExp(
  [
    "-----BEGIN [A-Z ]*PRIVATE KEY-----[\\s\\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)",
    "\\b(sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}" +
      "|xox[baprs]-[A-Za-z0-9-]{10,}|eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,})",
    "\\b[Bb]earer\\s+[A-Za-z0-9._~+/=-]{8,}",
    "(?<=://)[^/\\s:@]+:[^/\\s@]+(?=@)",
  ].join("|"),
  "g",
);

export const MARK = "[redacted]";

/** PostgreSQL cannot store NUL or lone surrogates, so they are replaced before the patterns run. */
export function redactText(text: string): string {
  return text.toWellFormed().replaceAll("\u0000", "\ufffd").replace(SECRET_VALUE, MARK);
}

/** Depth is limited by the request schema before this is called. */
export function redact(value: unknown): unknown {
  if (typeof value === "string") return redactText(value);
  if (Array.isArray(value)) return value.map(redact);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, v]) => {
        // "tokens_in": 12 is a count, not a secret: numbers and booleans are kept.
        const hide = SECRET_KEY.test(key) && v !== null && typeof v !== "number" && typeof v !== "boolean";
        return [redactText(key), hide ? MARK : redact(v)];
      }),
    );
  }
  return value;
}
