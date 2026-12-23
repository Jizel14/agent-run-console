import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { buildApp } from "../src/app.js";
import type { Config } from "../src/config.js";
import { createDb, migrate } from "../src/db.js";

export const INGEST = "test-ingest-token-0123456789abcdef";
export const USER = "test-user-token-0123456789abcdefgh";

function adminUrl(): string {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error("set TEST_DATABASE_URL (scripts/test-db.sh start prints it)");
  return url;
}

export async function setup(overrides: Partial<Config> = {}, options: { heartbeatMs?: number } = {}) {
  const name = `arc_test_${randomBytes(6).toString("hex")}`;
  const admin = new pg.Client({ connectionString: adminUrl() });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);

  const url = new URL(adminUrl());
  url.pathname = `/${name}`;
  const config: Config = {
    databaseUrl: url.toString(),
    ingestToken: INGEST,
    userToken: USER,
    host: "127.0.0.1",
    port: 0,
    cookieSecure: false,
    pricesFile: fileURLToPath(new URL("../../../config/prices.example.json", import.meta.url)),
    webDir: "/nonexistent",
    warden: null,
    ...overrides,
  };
  const db = createDb(config.databaseUrl);
  await migrate(db);
  const app = await buildApp(config, db, options);
  await app.ready();

  const ingest = (path: string, payload: unknown, headers: Record<string, string> = {}) =>
    app.inject({
      method: "POST",
      url: path,
      headers: { authorization: `Bearer ${INGEST}`, "content-type": "application/json", ...headers },
      payload: typeof payload === "string" ? payload : JSON.stringify(payload),
    });

  async function login(address = "10.0.0.1") {
    const res = await app.inject({ method: "POST", url: "/v1/session", payload: { token: USER }, remoteAddress: address });
    const cookie = res.cookies.find((c) => c.name === "arc_session")!;
    return { cookie: { cookie: `arc_session=${cookie.value}` }, csrf: res.json().csrfToken as string, raw: cookie };
  }

  async function newRun(agentName = "test-agent", startedAt?: string) {
    const res = await ingest("/v1/runs", { agentName, ...(startedAt ? { startedAt } : {}) });
    return res.json().id as string;
  }

  return {
    app,
    db,
    ingest,
    login,
    newRun,
    async close() {
      await app.close();
      await db.end();
      await admin.query(`DROP DATABASE ${name} WITH (FORCE)`);
      await admin.end();
    },
  };
}

export type Harness = Awaited<ReturnType<typeof setup>>;

export const WARDEN_TOKEN = "fake-warden-token-0123456789";

export const pending = {
  id: "00112233445566ff",
  session_id: "s1",
  server: "email",
  tool: "send_email",
  arguments: { to: "someone@example.invalid", subject: "hello" },
  risk: "high",
  reasons: ["tool is marked sensitive"],
  taint_sources: ["web__fetch_page"],
  status: "pending",
  created_at: "2026-12-23T03:00:00.000Z",
  expires_at: "2026-12-23T03:05:00.000Z",
  decided_at: null,
  note: "",
  args_hash: "a".repeat(64),
};

/** Speaks just enough of mcp-warden's admin API (docs/api.md, version 1). */
export async function fakeWarden() {
  const state = { closed: false, broken: false, calls: [] as { method: string; url: string; body: string }[] };
  const read = async (req: IncomingMessage) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    return body;
  };
  const server: Server = createServer(async (req, res) => {
    const body = await read(req);
    state.calls.push({ method: req.method!, url: req.url!, body });
    const reply = (status: number, data: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    };
    if (req.headers.authorization !== `Bearer ${WARDEN_TOKEN}`) return reply(401, { error: "bad token" });
    if (state.broken) return reply(200, { nonsense: true });
    if (req.url!.startsWith("/v1/approvals?") || req.url === "/v1/approvals") return reply(200, { approvals: [pending] });
    if (req.url === `/v1/approvals/${pending.id}`) return reply(200, pending);
    if (req.url === `/v1/approvals/${pending.id}/decision`) {
      if (state.closed) return reply(409, { error: "expired" });
      const status = JSON.parse(body).decision === "approve" ? "approved" : "rejected";
      return reply(200, { ...pending, status });
    }
    reply(404, { error: "not found" });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return {
    state,
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    stop: () => new Promise<void>((r) => server.close(() => r())),
  };
}
