import type { ServerResponse } from "node:http";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import type { Context } from "../context.js";
import { HttpError } from "../errors.js";

const MAX_STREAMS = 20;

/** Server-sent events. Only run ids are pushed; the browser then reads them through the normal API. */
export const liveRoutes =
  ({ auth, events }: Context, heartbeatMs = 20_000): FastifyPluginAsyncZod =>
  async (app) => {
    const open = new Set<ServerResponse>();
    app.addHook("preClose", async () => {
      for (const res of open) res.end();
    });

    app.get(
      "/v1/events",
      { onRequest: auth.user, schema: { tags: ["read"], security: [{ session: [] }] } },
      (req, reply) => {
        if (open.size >= MAX_STREAMS) throw new HttpError(429, "too_many_streams");
        reply.hijack();
        const res = reply.raw;
        res.writeHead(200, {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        });
        res.write("retry: 3000\n\n");
        open.add(res);
        const onRun = (id: string) => res.write(`event: run\ndata: ${JSON.stringify({ id })}\n\n`);
        events.on("run", onRun);
        const beat = setInterval(async () => {
          // A logout or an expired session must also end the stream.
          if (await auth.readSession(req).catch(() => null)) res.write(": ping\n\n");
          else res.end();
        }, heartbeatMs);
        res.on("close", () => {
          clearInterval(beat);
          events.off("run", onRun);
          open.delete(res);
        });
      },
    );
  };
