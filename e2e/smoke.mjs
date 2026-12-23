// End to end: the built server, the real database, the Python demo client, and the HTTP API a browser uses.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";

const pg = createRequire(new URL("../apps/api/package.json", import.meta.url))("pg");
const base = process.env.TEST_DATABASE_URL;
assert(base, "set TEST_DATABASE_URL (scripts/test-db.sh start prints it)");

const port = Number(process.env.E2E_PORT ?? 18794);
const url = `http://127.0.0.1:${port}`;
const database = `arc_e2e_${randomBytes(6).toString("hex")}`;
const ingest = randomBytes(24).toString("hex");
const user = randomBytes(24).toString("hex");

const admin = new pg.Client({ connectionString: base });
await admin.connect();
await admin.query(`CREATE DATABASE ${database}`);
const dbUrl = new URL(base);
dbUrl.pathname = `/${database}`;

const server = spawn("node", ["apps/api/dist/main.js"], {
  env: { PATH: process.env.PATH, DATABASE_URL: dbUrl.toString(), INGEST_TOKEN: ingest, USER_TOKEN: user, PORT: String(port) },
  stdio: ["ignore", "ignore", "inherit"],
});

try {
  for (let i = 0; ; i++) {
    if (await fetch(url).then((r) => r.ok, () => false)) break;
    assert(i < 100 && server.exitCode === null, "server did not start");
    await new Promise((r) => setTimeout(r, 100));
  }
  execFileSync("python3", ["clients/python/demo.py", "--url", url], {
    env: { PATH: process.env.PATH, INGEST_TOKEN: ingest, PYTHONDONTWRITEBYTECODE: "1" },
    stdio: "inherit",
  });

  const login = await fetch(`${url}/v1/session`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: url },
    body: JSON.stringify({ token: user }),
  });
  assert.equal(login.status, 200);
  const headers = { Cookie: login.headers.get("set-cookie").split(";")[0] };
  const get = async (path) => (await fetch(url + path, { headers })).json();

  const { runs } = await get("/v1/runs");
  assert.equal(runs.length, 4);
  const byName = Object.fromEntries(runs.map((r) => [r.agentName, r]));
  assert.equal(byName["demo-support-agent"].cost.unpricedSteps, 1);
  assert.equal(byName["demo-triage-agent"].status, "running");

  const { steps } = await get(`/v1/runs/${byName["demo-migration-agent"].id}/steps`);
  assert.equal(steps[1].input.password, "[redacted]");

  assert.deepEqual(await get("/v1/approvals"), { configured: false, approvals: [] });
  for (const path of ["/", `/runs/${runs[0].id}`]) {
    assert.match(await (await fetch(url + path)).text(), /<div id="root">/);
  }
  console.log("e2e smoke: ok");
} finally {
  server.kill("SIGTERM");
  await new Promise((r) => (server.exitCode === null ? server.once("exit", r) : r()));
  await admin.query(`DROP DATABASE ${database} WITH (FORCE)`);
  await admin.end();
}
