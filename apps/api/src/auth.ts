import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { Config } from "./config.js";
import type { Db } from "./db.js";
import { HttpError } from "./errors.js";

export const COOKIE = "arc_session";
export const SESSION_SECONDS = 12 * 3600;

export const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** Compares digests, so the comparison takes the same time whatever the length of the input. */
export function sameSecret(a: string, b: string): boolean {
  return timingSafeEqual(Buffer.from(sha256(a)), Buffer.from(sha256(b)));
}

export interface Session {
  csrf: string;
}

/** A browser sends Origin on cross-site writes. When it is there it must match the Host it talked to. */
export function checkOrigin(req: FastifyRequest): void {
  const { origin, host } = req.headers;
  if (origin === undefined) return;
  if (!URL.canParse(origin) || new URL(origin).host !== host) throw new HttpError(403, "bad_origin");
}

export function makeAuth(db: Db, config: Config) {
  const userTokenHash = sha256(config.userToken);

  async function readSession(req: FastifyRequest): Promise<Session | null> {
    const id = req.cookies[COOKIE];
    if (!id) return null;
    const found = await db.query<Session>(
      // token_hash: changing USER_TOKEN ends the sessions opened with the old one.
      "SELECT csrf FROM sessions WHERE id_hash = $1 AND token_hash = $2 AND expires_at > now()",
      [sha256(id), userTokenHash],
    );
    return found.rows[0] ?? null;
  }

  return {
    readSession,

    async ingest(req: FastifyRequest): Promise<void> {
      const given = req.headers.authorization ?? "";
      if (!sameSecret(given, `Bearer ${config.ingestToken}`)) throw new HttpError(401, "unauthorized");
    },

    async user(req: FastifyRequest): Promise<void> {
      if (!(await readSession(req))) throw new HttpError(401, "unauthorized");
    },

    /** For state-changing routes used by the browser: session, same origin and CSRF token. */
    async userWrite(req: FastifyRequest): Promise<void> {
      const session = await readSession(req);
      if (!session) throw new HttpError(401, "unauthorized");
      checkOrigin(req);
      const header = req.headers["x-csrf-token"];
      if (typeof header !== "string" || !sameSecret(header, session.csrf)) throw new HttpError(403, "bad_csrf_token");
    },

    async open(reply: FastifyReply): Promise<Session> {
      const id = randomBytes(32).toString("base64url");
      const csrf = randomBytes(32).toString("base64url");
      await db.query("DELETE FROM sessions WHERE expires_at <= now()");
      await db.query(
        "INSERT INTO sessions (id_hash, token_hash, csrf, expires_at) VALUES ($1, $2, $3, now() + make_interval(secs => $4))",
        [sha256(id), userTokenHash, csrf, SESSION_SECONDS],
      );
      reply.setCookie(COOKIE, id, {
        path: "/",
        httpOnly: true,
        sameSite: "strict",
        secure: config.cookieSecure,
        maxAge: SESSION_SECONDS,
      });
      return { csrf };
    },

    async close(req: FastifyRequest, reply: FastifyReply): Promise<void> {
      const id = req.cookies[COOKIE];
      if (id) await db.query("DELETE FROM sessions WHERE id_hash = $1", [sha256(id)]);
      reply.clearCookie(COOKIE, { path: "/" });
    },
  };
}

export type Auth = ReturnType<typeof makeAuth>;
