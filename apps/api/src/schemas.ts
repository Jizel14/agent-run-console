import { z } from "zod";

export const LIMITS = {
  body: 1024 * 1024,
  payload: 64 * 1024,
  depth: 32,
  batch: 100,
  stepsPerRun: 5000,
};

/** Iterative, so that a deeply nested body cannot overflow the stack. */
function tooDeep(value: unknown): boolean {
  const stack: [unknown, number][] = [[value, 0]];
  while (stack.length > 0) {
    const [v, depth] = stack.pop()!;
    if (v === null || typeof v !== "object") continue;
    if (depth >= LIMITS.depth) return true;
    for (const child of Object.values(v)) stack.push([child, depth + 1]);
  }
  return false;
}

const Json = z.unknown().superRefine((value, ctx) => {
  if (value === undefined) return;
  if (tooDeep(value)) ctx.addIssue({ code: "custom", message: `nested deeper than ${LIMITS.depth}` });
  else if (Buffer.byteLength(JSON.stringify(value)) > LIMITS.payload) {
    ctx.addIssue({ code: "custom", message: `larger than ${LIMITS.payload} bytes` });
  }
});

const Time = z.iso
  .datetime({ offset: true })
  .refine((s) => s >= "2000" && s < "2100", "year out of range");
const Name = z.string().min(1).max(200);
const Count = z.number().int().min(0).max(1_000_000_000);
const ErrorText = z.string().max(4000);

export const RunStatus = z.enum(["running", "succeeded", "failed", "cancelled"]);
export const StepType = z.enum(["model_call", "tool_call", "approval", "note"]);

export const NewRun = z.strictObject({
  agentName: Name,
  startedAt: Time.optional(),
  metadata: z
    .record(z.string().max(100), z.union([z.string().max(1000), z.number(), z.boolean()]))
    .refine((m) => Object.keys(m).length <= 30, "too many keys")
    .optional(),
});

export const NewStep = z.strictObject({
  id: z.string().min(1).max(100),
  parentId: z.string().min(1).max(100).optional(),
  type: StepType,
  name: Name,
  input: Json.optional(),
  output: Json.optional(),
  model: Name.optional(),
  tokensIn: Count.optional(),
  tokensOut: Count.optional(),
  durationMs: Count.optional(),
  error: ErrorText.optional(),
  startedAt: Time.optional(),
});

export const StepBatch = z.strictObject({ steps: z.array(NewStep).min(1).max(LIMITS.batch) });

export const EndRun = z.strictObject({
  status: RunStatus.exclude(["running"]),
  endedAt: Time.optional(),
  error: ErrorText.optional(),
});

export const IdempotencyHeaders = z.object({ "idempotency-key": z.string().min(8).max(200) });

export const RunId = z.object({ id: z.uuid() });

export const Run = z.object({
  id: z.string(),
  agentName: z.string(),
  status: RunStatus,
  startedAt: z.string(),
  endedAt: z.string().nullable(),
  durationMs: z.number().nullable(),
  error: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()),
  stepCount: z.number(),
  errorCount: z.number(),
  tokensIn: z.number(),
  tokensOut: z.number(),
  cost: z.object({
    /** null when no step could be priced and at least one should have been. */
    knownMicros: z.number().nullable(),
    unpricedSteps: z.number(),
    currency: z.string(),
  }),
});

export const Step = z.object({
  seq: z.number(),
  id: z.string(),
  parentId: z.string().nullable(),
  type: StepType,
  name: z.string(),
  input: z.unknown(),
  output: z.unknown(),
  model: z.string().nullable(),
  tokensIn: z.number().nullable(),
  tokensOut: z.number().nullable(),
  durationMs: z.number().nullable(),
  error: z.string().nullable(),
  priceStatus: z.enum(["priced", "unknown", "not_applicable"]),
  costMicros: z.number().nullable(),
  startedAt: z.string(),
});

export const RunList = z.object({ runs: z.array(Run), nextCursor: z.string().nullable() });
export const StepList = z.object({ steps: z.array(Step), nextCursor: z.number().nullable() });
export const ApiError = z.object({ error: z.string(), message: z.string().optional() });

export const RunQuery = z.object({
  status: RunStatus.optional(),
  agent: z.string().max(200).optional(),
  cursor: z.string().max(300).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});

export const StepQuery = z.object({
  after: z.coerce.number().int().min(0).max(2_000_000_000).default(0),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});

export const Approval = z.object({
  id: z.string(),
  session_id: z.string(),
  server: z.string(),
  tool: z.string(),
  arguments: z.record(z.string(), z.unknown()),
  risk: z.enum(["low", "medium", "high"]),
  reasons: z.array(z.string()),
  taint_sources: z.array(z.string()),
  status: z.enum(["pending", "approved", "rejected", "expired"]),
  created_at: z.string(),
  expires_at: z.string().nullable(),
  decided_at: z.string().nullable(),
  note: z.string().nullable(),
  args_hash: z.string(),
});

export type RunOut = z.infer<typeof Run>;
export type StepOut = z.infer<typeof Step>;
