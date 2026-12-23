import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { checkOrigin, sameSecret } from "../auth.js";
import type { Context } from "../context.js";
import { HttpError } from "../errors.js";
import { ApiError } from "../schemas.js";

const SessionOut = z.object({ csrfToken: z.string() });

export const sessionRoutes =
  ({ auth, config }: Context): FastifyPluginAsyncZod =>
  async (app) => {
    app.post(
      "/v1/session",
      {
        bodyLimit: 4096,
        config: { rateLimit: { max: 5, timeWindow: "1 minute" } },
        schema: {
          tags: ["session"],
          body: z.strictObject({ token: z.string().min(1).max(500) }),
          response: { 200: SessionOut, 401: ApiError, 403: ApiError, 429: ApiError },
        },
      },
      async (req, reply) => {
        checkOrigin(req);
        if (!sameSecret(req.body.token, config.userToken)) throw new HttpError(401, "wrong_token");
        const session = await auth.open(reply);
        return { csrfToken: session.csrf };
      },
    );

    app.get(
      "/v1/session",
      { schema: { tags: ["session"], security: [{ session: [] }], response: { 200: SessionOut, 401: ApiError } } },
      async (req) => {
        const session = await auth.readSession(req);
        if (!session) throw new HttpError(401, "unauthorized");
        return { csrfToken: session.csrf };
      },
    );

    app.delete(
      "/v1/session",
      {
        onRequest: auth.userWrite,
        schema: { tags: ["session"], security: [{ session: [] }], response: { 204: z.null(), 401: ApiError, 403: ApiError } },
      },
      async (req, reply) => {
        await auth.close(req, reply);
        return reply.code(204).send(null);
      },
    );
  };
