import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { Context } from "../context.js";
import { HttpError } from "../errors.js";
import { ApiError, Run, RunId, RunList, RunQuery, type RunOut, StepList, StepQuery, type StepOut } from "../schemas.js";

interface RunRow {
  id: string;
  agent_name: string;
  status: RunOut["status"];
  started_at: Date;
  ended_at: Date | null;
  error: string | null;
  metadata: Record<string, unknown>;
  step_count: number;
  error_count: number;
  tokens_in: string;
  tokens_out: string;
  cost_micros: string;
  priced_steps: number;
  unpriced_steps: number;
}

export function toRun(r: RunRow, currency: string): RunOut {
  return {
    id: r.id,
    agentName: r.agent_name,
    status: r.status,
    startedAt: r.started_at.toISOString(),
    endedAt: r.ended_at?.toISOString() ?? null,
    durationMs: r.ended_at ? Math.max(0, r.ended_at.getTime() - r.started_at.getTime()) : null,
    error: r.error,
    metadata: r.metadata,
    stepCount: r.step_count,
    errorCount: r.error_count,
    tokensIn: Number(r.tokens_in),
    tokensOut: Number(r.tokens_out),
    cost: {
      knownMicros: r.priced_steps === 0 && r.unpriced_steps > 0 ? null : Number(r.cost_micros),
      unpricedSteps: r.unpriced_steps,
      currency,
    },
  };
}

const Cursor = z.tuple([z.iso.datetime(), z.uuid()]);

function decodeCursor(text: string): z.infer<typeof Cursor> {
  try {
    return Cursor.parse(JSON.parse(Buffer.from(text, "base64url").toString("utf8")));
  } catch {
    throw new HttpError(400, "bad_cursor");
  }
}

export const readRoutes =
  ({ db, auth, prices }: Context): FastifyPluginAsyncZod =>
  async (app) => {
    const security = [{ session: [] }];
    app.addHook("onRequest", auth.user);

    app.get(
      "/v1/runs",
      { schema: { tags: ["read"], security, querystring: RunQuery, response: { 200: RunList, 400: ApiError, 401: ApiError } } },
      async (req) => {
        const { status, agent, cursor, limit } = req.query;
        const where: string[] = [];
        const values: unknown[] = [];
        const param = (v: unknown) => `$${values.push(v)}`;
        if (status) where.push(`status = ${param(status)}`);
        if (agent) where.push(`agent_name ILIKE ${param(`%${agent.replace(/[\\%_]/g, "\\$&")}%`)}`);
        if (cursor) {
          const [startedAt, id] = decodeCursor(cursor);
          where.push(`(started_at, id) < (${param(startedAt)}::timestamptz, ${param(id)}::uuid)`);
        }
        const found = await db.query<RunRow>(
          `SELECT * FROM runs ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
           ORDER BY started_at DESC, id DESC LIMIT ${param(limit + 1)}`,
          values,
        );
        const rows = found.rows.slice(0, limit);
        const last = rows.at(-1);
        const nextCursor =
          found.rows.length > limit && last
            ? Buffer.from(JSON.stringify([last.started_at.toISOString(), last.id])).toString("base64url")
            : null;
        return { runs: rows.map((r) => toRun(r, prices.currency)), nextCursor };
      },
    );

    app.get(
      "/v1/runs/:id",
      { schema: { tags: ["read"], security, params: RunId, response: { 200: Run, 401: ApiError, 404: ApiError } } },
      async (req) => {
        const found = await db.query<RunRow>("SELECT * FROM runs WHERE id = $1", [req.params.id]);
        if (!found.rows[0]) throw new HttpError(404, "run_not_found");
        return toRun(found.rows[0], prices.currency);
      },
    );

    app.get(
      "/v1/runs/:id/steps",
      {
        schema: {
          tags: ["read"],
          security,
          params: RunId,
          querystring: StepQuery,
          response: { 200: StepList, 401: ApiError, 404: ApiError },
        },
      },
      async (req) => {
        const { after, limit } = req.query;
        const run = await db.query("SELECT 1 FROM runs WHERE id = $1", [req.params.id]);
        if (!run.rowCount) throw new HttpError(404, "run_not_found");
        const found = await db.query<Omit<StepOut, "startedAt" | "costMicros"> & { startedAt: Date; costMicros: string | null }>(
          `SELECT seq, id, parent_id AS "parentId", type, name, input, output, model, tokens_in AS "tokensIn",
             tokens_out AS "tokensOut", duration_ms AS "durationMs", error, price_status AS "priceStatus",
             cost_micros AS "costMicros", started_at AS "startedAt"
           FROM steps WHERE run_id = $1 AND seq > $2 ORDER BY seq LIMIT $3`,
          [req.params.id, after, limit + 1],
        );
        const rows = found.rows.slice(0, limit);
        return {
          steps: rows.map((r) => ({
            ...r,
            costMicros: r.costMicros === null ? null : Number(r.costMicros),
            startedAt: r.startedAt.toISOString(),
          })),
          nextCursor: found.rows.length > limit ? (rows.at(-1)?.seq ?? null) : null,
        };
      },
    );
  };
