export type RunStatus = "running" | "succeeded" | "failed" | "cancelled";

export interface Run {
  id: string;
  agentName: string;
  status: RunStatus;
  startedAt: string;
  endedAt: string | null;
  durationMs: number | null;
  error: string | null;
  metadata: Record<string, unknown>;
  stepCount: number;
  errorCount: number;
  tokensIn: number;
  tokensOut: number;
  cost: { knownMicros: number | null; unpricedSteps: number; currency: string };
}

export interface Step {
  seq: number;
  id: string;
  parentId: string | null;
  type: "model_call" | "tool_call" | "approval" | "note";
  name: string;
  input: unknown;
  output: unknown;
  model: string | null;
  tokensIn: number | null;
  tokensOut: number | null;
  durationMs: number | null;
  error: string | null;
  priceStatus: "priced" | "unknown" | "not_applicable";
  costMicros: number | null;
  startedAt: string;
}

export interface Approval {
  id: string;
  server: string;
  tool: string;
  arguments: Record<string, unknown>;
  risk: "low" | "medium" | "high";
  reasons: string[];
  taint_sources: string[];
  status: "pending" | "approved" | "rejected" | "expired";
  created_at: string;
  expires_at: string | null;
  decided_at: string | null;
  note: string | null;
  args_hash: string;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

let csrf = "";
let onSignedOut = () => {};
export const whenSignedOut = (handler: () => void) => {
  onSignedOut = handler;
};

export async function api<T>(path: string, method = "GET", body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (method !== "GET") headers["X-CSRF-Token"] = csrf;
  const res = await fetch(path, { method, headers, body: body === undefined ? null : JSON.stringify(body) });
  if (res.status === 204) return undefined as T;
  const data = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
  if (!res.ok) {
    if (res.status === 401 && path !== "/v1/session") onSignedOut();
    throw new ApiError(res.status, data.error ?? "error", data.message ?? `request failed (${res.status})`);
  }
  return data as T;
}

export async function session(token?: string): Promise<void> {
  const out = await api<{ csrfToken: string }>("/v1/session", token === undefined ? "GET" : "POST", token === undefined ? undefined : { token });
  csrf = out.csrfToken;
}

export async function allSteps(runId: string, after = 0): Promise<Step[]> {
  const steps: Step[] = [];
  let cursor: number | null = after;
  while (cursor !== null) {
    const page: { steps: Step[]; nextCursor: number | null } = await api(`/v1/runs/${runId}/steps?after=${cursor}&limit=500`);
    steps.push(...page.steps);
    cursor = page.nextCursor;
  }
  return steps;
}
