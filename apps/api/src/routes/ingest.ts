import { randomUUID } from "node:crypto";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type pg from "pg";
import { z } from "zod";
import { sha256 } from "../auth.js";
import type { Context } from "../context.js";
import { tx } from "../db.js";
import { HttpError } from "../errors.js";
import { priceStep } from "../pricing.js";
import { redact, redactText } from "../redact.js";
import { ApiError, EndRun, IdempotencyHeaders, LIMITS, NewRun, RunId, StepBatch } from "../schemas.js";

const Created = z.object({ id: z.string() });
const Accepted = z.object({ accepted: z.number(), lastSeq: z.number(), unpriced: z.number() });
const Ended = z.object({ id: z.string(), status: z.string() });

async function replay<T>(c: pg.PoolClient, scope: string, key: string, bodyHash: string): Promise<T | null> {
  const found = await c.query<{ body_hash: string; response: T }>(
    "SELECT body_hash, response FROM idempotency WHERE scope = $1 AND key = $2",
    [scope, key],
  );
  const row = found.rows[0];
  if (!row) return null;
  if (row.body_hash !== bodyHash) {
    throw new HttpError(422, "idempotency_key_reused", "this key was used with a different body");
  }
  return row.response;
}

async function remember(c: pg.PoolClient, scope: string, key: string, bodyHash: string, response: object) {
  await c.query("INSERT INTO idempotency (scope, key, body_hash, response) VALUES ($1, $2, $3, $4)", [
    scope,
    key,
    bodyHash,
    JSON.stringify(response),
  ]);
}

/** Locks the run row, so that writes to one run happen one after the other. */
async function lockRun(c: pg.PoolClient, id: string) {
  const found = await c.query<{ status: string; step_count: number }>(
    "SELECT status, step_count FROM runs WHERE id = $1 FOR UPDATE",
    [id],
  );
  const run = found.rows[0];
  if (!run) throw new HttpError(404, "run_not_found");
  return run;
}

export const ingestRoutes =
  ({ db, auth, events, prices }: Context): FastifyPluginAsyncZod =>
  async (app) => {
    const security = [{ ingestToken: [] }];

    app.post(
      "/v1/runs",
      {
        onRequest: auth.ingest,
        schema: {
          tags: ["ingest"],
          security,
          headers: IdempotencyHeaders.partial(),
          body: NewRun,
          response: { 201: Created, 401: ApiError, 422: ApiError },
        },
      },
      async (req, reply) => {
        const body = req.body;
        const metadata = redact(body.metadata ?? {});
        const agentName = redactText(body.agentName);
        const key = req.headers["idempotency-key"];
        const bodyHash = sha256(JSON.stringify([agentName, body.startedAt ?? null, metadata]));
        const result = await tx(db, async (c) => {
          if (key) {
            // Two concurrent creates with one key must not both insert.
            await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [key]);
            const earlier = await replay<{ id: string }>(c, "runs", key, bodyHash);
            if (earlier) return earlier;
          }
          const id = randomUUID();
          await c.query(
            "INSERT INTO runs (id, agent_name, status, started_at, metadata) VALUES ($1, $2, 'running', $3, $4)",
            [id, agentName, body.startedAt ?? new Date(), JSON.stringify(metadata)],
          );
          if (key) await remember(c, "runs", key, bodyHash, { id });
          return { id };
        });
        events.emit("run", result.id);
        return reply.code(201).send(result);
      },
    );

    app.post(
      "/v1/runs/:id/steps",
      {
        onRequest: auth.ingest,
        schema: {
          tags: ["ingest"],
          security,
          headers: IdempotencyHeaders,
          params: RunId,
          body: StepBatch,
          response: { 200: Accepted, 400: ApiError, 401: ApiError, 404: ApiError, 409: ApiError, 422: ApiError },
        },
      },
      async (req) => {
        const runId = req.params.id;
        const key = req.headers["idempotency-key"];
        const steps = req.body.steps.map((s) => ({
          ...s,
          name: redactText(s.name),
          model: s.model === undefined ? undefined : redactText(s.model),
          input: s.input === undefined ? null : JSON.stringify(redact(s.input)),
          output: s.output === undefined ? null : JSON.stringify(redact(s.output)),
          error: s.error === undefined ? null : redactText(s.error),
        }));
        // Hashed after redaction: nothing derived from a secret is stored.
        const bodyHash = sha256(JSON.stringify(steps));

        const result = await tx(db, async (c) => {
          const run = await lockRun(c, runId);
          const scope = `steps:${runId}`;
          const earlier = await replay<z.infer<typeof Accepted>>(c, scope, key, bodyHash);
          if (earlier) return earlier;
          if (run.status !== "running") throw new HttpError(409, "run_ended");
          if (run.step_count + steps.length > LIMITS.stepsPerRun) throw new HttpError(409, "run_step_limit");

          const ids = steps.map((s) => s.id);
          const parents = steps.flatMap((s) => (s.parentId ? [s.parentId] : []));
          const existing = await c.query<{ id: string }>("SELECT id FROM steps WHERE run_id = $1 AND id = ANY($2)", [
            runId,
            [...ids, ...parents],
          ]);
          const known = new Set(existing.rows.map((r) => r.id));

          let seq = run.step_count;
          const total = { tokensIn: 0, tokensOut: 0, errors: 0, micros: 0, priced: 0, unpriced: 0 };
          for (const s of steps) {
            if (known.has(s.id)) throw new HttpError(409, "duplicate_step", `step ${s.id} already exists`);
            // A parent must already be known, which also rules out cycles.
            if (s.parentId && !known.has(s.parentId)) {
              throw new HttpError(400, "unknown_parent", `parent ${s.parentId} must be sent before its children`);
            }
            known.add(s.id);
            const cost = priceStep(prices, s);
            seq += 1;
            total.tokensIn += s.tokensIn ?? 0;
            total.tokensOut += s.tokensOut ?? 0;
            total.errors += s.error === null ? 0 : 1;
            total.micros += cost.micros ?? 0;
            total.priced += cost.status === "priced" ? 1 : 0;
            total.unpriced += cost.status === "unknown" ? 1 : 0;
            await c.query(
              `INSERT INTO steps (run_id, seq, id, parent_id, type, name, input, output, model, tokens_in, tokens_out,
                 duration_ms, error, price_status, cost_micros, started_at)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
              [runId, seq, s.id, s.parentId ?? null, s.type, s.name, s.input, s.output, s.model ?? null,
                s.tokensIn ?? null, s.tokensOut ?? null, s.durationMs ?? null, s.error, cost.status, cost.micros,
                s.startedAt ?? new Date()],
            );
          }
          await c.query(
            `UPDATE runs SET step_count = $2, error_count = error_count + $3, tokens_in = tokens_in + $4,
               tokens_out = tokens_out + $5, cost_micros = cost_micros + $6, priced_steps = priced_steps + $7,
               unpriced_steps = unpriced_steps + $8 WHERE id = $1`,
            [runId, seq, total.errors, total.tokensIn, total.tokensOut, total.micros, total.priced, total.unpriced],
          );
          const response = { accepted: steps.length, lastSeq: seq, unpriced: total.unpriced };
          await remember(c, scope, key, bodyHash, response);
          return response;
        });
        events.emit("run", runId);
        return result;
      },
    );

    app.post(
      "/v1/runs/:id/end",
      {
        onRequest: auth.ingest,
        schema: {
          tags: ["ingest"],
          security,
          params: RunId,
          body: EndRun,
          response: { 200: Ended, 401: ApiError, 404: ApiError, 409: ApiError },
        },
      },
      async (req) => {
        const { id } = req.params;
        const { status, endedAt, error } = req.body;
        await tx(db, async (c) => {
          const run = await lockRun(c, id);
          if (run.status === status) return; // a retry
          if (run.status !== "running") throw new HttpError(409, "run_ended", `run already ended as ${run.status}`);
          await c.query("UPDATE runs SET status = $2, ended_at = $3, error = $4 WHERE id = $1", [
            id,
            status,
            endedAt ?? new Date(),
            error === undefined ? null : redactText(error),
          ]);
        });
        events.emit("run", id);
        return { id, status };
      },
    );
  };
