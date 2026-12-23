import type { RunStatus } from "./lib/api";

const GLYPH: Record<string, string> = { running: "◌", succeeded: "●", failed: "✕", cancelled: "◇" };

/** Status is shown by word and shape, not by colour alone. */
export function Status({ value }: { value: RunStatus }) {
  return (
    <span className={`status status-${value}`}>
      <span aria-hidden="true">{GLYPH[value]}</span> {value}
    </span>
  );
}

export function Problem({ message }: { message: string }) {
  return message ? (
    <p role="alert" className="problem">
      {message}
    </p>
  ) : null;
}

export function Live({ on }: { on: boolean }) {
  return <span className={on ? "live on" : "live"}>{on ? "live" : "reconnecting"}</span>;
}
