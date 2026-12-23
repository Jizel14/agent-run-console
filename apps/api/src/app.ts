import { existsSync } from "node:fs";
import fastifyCookie from "@fastify/cookie";
import fastifyRateLimit from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import fastifySwagger from "@fastify/swagger";
import Fastify, { type FastifyError } from "fastify";
import {
  hasZodFastifySchemaValidationErrors,
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from "fastify-type-provider-zod";
import { makeAuth } from "./auth.js";
import type { Config } from "./config.js";
import type { Context } from "./context.js";
import type { Db } from "./db.js";
import { HttpError } from "./errors.js";
import { RunEvents } from "./events.js";
import { loadPrices } from "./pricing.js";
import { approvalRoutes } from "./routes/approvals.js";
import { ingestRoutes } from "./routes/ingest.js";
import { liveRoutes } from "./routes/live.js";
import { readRoutes } from "./routes/read.js";
import { sessionRoutes } from "./routes/session.js";
import { LIMITS } from "./schemas.js";

export const CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; " +
  "base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

export async function buildApp(config: Config, db: Db, options: { logger?: boolean; heartbeatMs?: number } = {}) {
  const app = Fastify({
    logger: options.logger ?? false,
    bodyLimit: LIMITS.body,
  }).withTypeProvider<ZodTypeProvider>();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  const context: Context = {
    config,
    db,
    auth: makeAuth(db, config),
    events: new RunEvents(),
    prices: loadPrices(config.pricesFile),
  };
  context.events.setMaxListeners(50);

  app.addHook("onRequest", async (req, reply) => {
    reply.headers({
      "Content-Security-Policy": CSP,
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cross-Origin-Resource-Policy": "same-origin",
    });
    if (req.url.startsWith("/v1/")) reply.header("Cache-Control", "no-store");
  });

  app.setErrorHandler<FastifyError>((err, req, reply) => {
    if (err instanceof HttpError) {
      return reply.code(err.status).send({ error: err.code, message: err.message });
    }
    if (hasZodFastifySchemaValidationErrors(err)) {
      // Paths and reasons only: the rejected values are not echoed back.
      const message = err.validation.map((v) => `${v.instancePath || "/"}: ${v.message}`).slice(0, 5).join("; ");
      return reply.code(400).send({ error: "invalid_request", message });
    }
    const status = err.statusCode ?? 500;
    if (status === 413) return reply.code(413).send({ error: "payload_too_large" });
    if (status === 429) return reply.code(429).send({ error: "too_many_requests", message: err.message });
    if (status < 500) return reply.code(status).send({ error: "bad_request", message: err.message });
    req.log.error(err);
    return reply.code(500).send({ error: "internal_error" });
  });

  await app.register(fastifyCookie);
  await app.register(fastifyRateLimit, { global: false });
  await app.register(fastifySwagger, {
    openapi: {
      info: { title: "Agent Run Console API", version: "0.1.0" },
      components: {
        securitySchemes: {
          ingestToken: { type: "http", scheme: "bearer" },
          session: { type: "apiKey", in: "cookie", name: "arc_session" },
        },
      },
    },
    transform: jsonSchemaTransform,
  });

  await app.register(sessionRoutes(context));
  await app.register(ingestRoutes(context));
  await app.register(readRoutes(context));
  await app.register(liveRoutes(context, options.heartbeatMs));
  await app.register(approvalRoutes(context));
  app.get("/openapi.json", { schema: { hide: true } }, () => app.swagger());

  const hasWeb = existsSync(config.webDir);
  if (hasWeb) await app.register(fastifyStatic, { root: config.webDir });
  app.setNotFoundHandler((req, reply) => {
    // Client-side routes get the page; unknown API paths stay 404.
    if (hasWeb && req.method === "GET" && !req.url.startsWith("/v1/")) return reply.sendFile("index.html");
    return reply.code(404).send({ error: "not_found" });
  });

  return app;
}
