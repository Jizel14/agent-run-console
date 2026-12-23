import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import type { Context } from "../context.js";
import { HttpError } from "../errors.js";
import { ApiError, Approval } from "../schemas.js";

const TIMEOUT_MS = 5000;

const ApprovalList = z.object({ configured: z.boolean(), approvals: z.array(Approval) });
const Decision = z.strictObject({
  decision: z.enum(["approve", "reject"]),
  note: z.string().max(500).optional(),
  /** Required to approve: the hash of the arguments the reviewer was shown. */
  argsHash: z.string().max(100).optional(),
});
// Only this exact shape is put into the upstream URL.
const ApprovalId = z.object({ id: z.string().regex(/^[0-9a-f]{16}$/) });

/** Server-side proxy to mcp-warden's admin API (version 1). The warden token never leaves this process. */
export const approvalRoutes =
  ({ auth, config }: Context): FastifyPluginAsyncZod =>
  async (app) => {
    const security = [{ session: [] }];

    async function warden<T>(path: string, schema: z.ZodType<T>, body?: object): Promise<T> {
      const target = config.warden;
      if (!target) throw new HttpError(503, "warden_not_configured");
      let res: Response;
      let data: unknown;
      try {
        res = await fetch(target.url + path, {
          method: body ? "POST" : "GET",
          headers: {
            Authorization: `Bearer ${target.token}`,
            ...(body ? { "Content-Type": "application/json" } : {}),
          },
          body: body ? JSON.stringify(body) : null,
          redirect: "error",
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
        data = await res.json();
      } catch (err) {
        app.log.warn({ err: (err as Error).message }, "mcp-warden unreachable");
        throw new HttpError(502, "warden_unavailable", "mcp-warden did not answer");
      }
      if (res.status === 404) throw new HttpError(404, "approval_not_found");
      if (res.status === 409) {
        throw new HttpError(409, "approval_closed", "this request was already decided or has expired");
      }
      if (res.status === 401 || res.status === 403) {
        throw new HttpError(502, "warden_refused", "mcp-warden refused the console: check WARDEN_URL and WARDEN_TOKEN");
      }
      const parsed = schema.safeParse(data);
      if (!res.ok || !parsed.success) {
        app.log.warn({ status: res.status }, "unexpected answer from mcp-warden");
        throw new HttpError(502, "warden_bad_response", "mcp-warden sent an unexpected answer");
      }
      return parsed.data;
    }

    const errors = { 401: ApiError, 403: ApiError, 404: ApiError, 409: ApiError, 502: ApiError, 503: ApiError };

    app.get(
      "/v1/approvals",
      {
        onRequest: auth.user,
        schema: {
          tags: ["approvals"],
          security,
          querystring: z.object({ status: Approval.shape.status.optional() }),
          response: { 200: ApprovalList, ...errors },
        },
      },
      async (req) => {
        if (!config.warden) return { configured: false, approvals: [] };
        const { status } = req.query;
        const data = await warden(
          `/v1/approvals${status ? `?status=${status}` : ""}`,
          z.object({ approvals: z.array(Approval) }),
        );
        return { configured: true, approvals: data.approvals };
      },
    );

    app.post(
      "/v1/approvals/:id/decision",
      {
        onRequest: auth.userWrite,
        schema: { tags: ["approvals"], security, params: ApprovalId, body: Decision, response: { 200: Approval, ...errors } },
      },
      async (req) => {
        const { id } = req.params;
        const { decision, note, argsHash } = req.body;
        if (decision === "approve") {
          const current = await warden(`/v1/approvals/${id}`, Approval);
          if (argsHash !== current.args_hash) {
            throw new HttpError(409, "review_required", "approve needs the hash of the arguments that were reviewed");
          }
        }
        return warden(`/v1/approvals/${id}/decision`, Approval, { decision, note: note ?? "" });
      },
    );
  };
