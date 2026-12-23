import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Harness, setup } from "./support.js";

let h: Harness;
let cookie: { cookie: string };
beforeAll(async () => {
  h = await setup();
  cookie = (await h.login()).cookie;
});
afterAll(() => h.close());

const key = (k: string) => ({ "idempotency-key": k });
const get = async (url: string) => (await h.app.inject({ url, headers: cookie })).json();
const note = (id: string, extra: object = {}) => ({ id, type: "note", name: "n", ...extra });

describe("idempotency", () => {
  it("stores a retried batch once", async () => {
    const run = await h.newRun();
    const body = { steps: [note("a"), note("b", { parentId: "a" })] };
    const first = await h.ingest(`/v1/runs/${run}/steps`, body, key("batch-key-1"));
    const second = await h.ingest(`/v1/runs/${run}/steps`, body, key("batch-key-1"));
    expect([first.statusCode, second.statusCode]).toEqual([200, 200]);
    expect(second.json()).toEqual(first.json());
    expect((await get(`/v1/runs/${run}`)).stepCount).toBe(2);
  });

  it("handles concurrent retries", async () => {
    const run = await h.newRun();
    const send = () => h.ingest(`/v1/runs/${run}/steps`, { steps: [note("a")] }, key("concurrent-key"));
    const all = await Promise.all([send(), send(), send(), send()]);
    expect(all.map((r) => r.statusCode)).toEqual([200, 200, 200, 200]);
    expect((await get(`/v1/runs/${run}`)).stepCount).toBe(1);

    const create = () => h.ingest("/v1/runs", { agentName: "same" }, key("concurrent-run-key"));
    const ids = (await Promise.all([create(), create(), create()])).map((r) => r.json().id);
    expect(new Set(ids).size).toBe(1);
  });

  it("refuses a reused key, a duplicate step and an unknown parent, all without storing anything", async () => {
    const run = await h.newRun();
    const url = `/v1/runs/${run}/steps`;
    await h.ingest(url, { steps: [note("a")] }, key("first-key-1"));
    expect((await h.ingest(url, { steps: [note("b")] }, key("first-key-1"))).statusCode).toBe(422);
    expect((await h.ingest(url, { steps: [note("c"), note("a")] }, key("second-key"))).statusCode).toBe(409);
    expect((await h.ingest(url, { steps: [note("d", { parentId: "zzz" })] }, key("third-key-1"))).statusCode).toBe(400);
    expect((await h.ingest(url, { steps: [note("e", { parentId: "e" })] }, key("self-parent"))).statusCode).toBe(400);
    expect((await h.ingest(url, { steps: [note("f")] })).statusCode).toBe(400);
    expect((await get(`/v1/runs/${run}`)).stepCount).toBe(1);
  });

  it("closes a run once", async () => {
    const run = await h.newRun();
    expect((await h.ingest(`/v1/runs/${run}/end`, { status: "succeeded" })).statusCode).toBe(200);
    expect((await h.ingest(`/v1/runs/${run}/end`, { status: "succeeded" })).statusCode).toBe(200);
    expect((await h.ingest(`/v1/runs/${run}/end`, { status: "failed" })).statusCode).toBe(409);
    expect((await h.ingest(`/v1/runs/${run}/steps`, { steps: [note("late")] }, key("late-key-1"))).statusCode).toBe(409);
  });
});

describe("limits", () => {
  it("rejects oversized and malformed input", async () => {
    const run = await h.newRun();
    const url = `/v1/runs/${run}/steps`;
    const status = async (body: unknown, k: string) => (await h.ingest(url, body, key(k))).statusCode;
    expect(await status({ steps: [note("big", { input: "x".repeat(70_000) })] }, "limit-key-1")).toBe(400);
    expect(await status({ steps: [note("huge", { input: "x".repeat(1_100_000) })] }, "limit-key-2")).toBe(413);
    expect(await status({ steps: Array.from({ length: 101 }, (_, i) => note(`s${i}`)) }, "limit-key-3")).toBe(400);
    const deep = `{"steps":[{"id":"d","type":"note","name":"n","input":${"[".repeat(50_000)}${"]".repeat(50_000)}}]}`;
    expect(await status(deep, "limit-key-4")).toBe(400);
    expect(await status('{"steps":[{"id":"p","type":"note","name":"n","input":{"__proto__":{"a":1}}}]}', "limit-key-5")).toBe(400);
    expect(await status({ steps: [note("neg", { tokensIn: -1 })] }, "limit-key-6")).toBe(400);
    expect(await status({ steps: [note("extra", { costMicros: 0 })] }, "limit-key-7")).toBe(400);
    expect((await get(`/v1/runs/${run}`)).stepCount).toBe(0);
  });

  it("stores characters PostgreSQL cannot hold as replacements", async () => {
    const run = await h.newRun("nul\u0000agent");
    const res = await h.ingest(`/v1/runs/${run}/steps`, { steps: [note("a", { output: { "k\u0000": "v\ud800" } })] }, key("nul-key-01"));
    expect(res.statusCode).toBe(200);
    expect((await get(`/v1/runs/${run}/steps`)).steps[0].output).toEqual({ "k\ufffd": "v\ufffd" });
  });
});

describe("cost", () => {
  it("computes integer micro-units and never turns an unknown price into zero", async () => {
    const run = await h.newRun();
    const step = (id: string, extra: object) => ({ id, type: "model_call", name: "m", ...extra });
    await h.ingest(
      `/v1/runs/${run}/steps`,
      {
        steps: [
          // 1000 * 3 + 500 * 15 micro-units
          step("a", { model: "demo-large", tokensIn: 1000, tokensOut: 500 }),
          // 2 * 0.25 = 0.5, rounded half up
          step("b", { model: "demo-small", tokensIn: 2, tokensOut: 0 }),
          step("c", { model: "not-in-the-table", tokensIn: 10, tokensOut: 10 }),
          step("d", { model: "toString", tokensIn: 10, tokensOut: 10 }),
          step("e", { model: "demo-large" }),
          note("f"),
        ],
      },
      key("cost-key-01"),
    );
    const { steps } = await get(`/v1/runs/${run}/steps`);
    expect(steps.map((s: { costMicros: number | null }) => s.costMicros)).toEqual([10_500, 1, null, null, null, null]);
    expect(steps.map((s: { priceStatus: string }) => s.priceStatus)).toEqual(
      ["priced", "priced", "unknown", "unknown", "unknown", "not_applicable"],
    );
    expect((await get(`/v1/runs/${run}`)).cost).toEqual({ knownMicros: 10_501, unpricedSteps: 3, currency: "USD" });

    const unknownOnly = await h.newRun();
    await h.ingest(`/v1/runs/${unknownOnly}/steps`, { steps: [step("a", { model: "mystery", tokensIn: 1, tokensOut: 1 })] }, key("cost-key-02"));
    expect((await get(`/v1/runs/${unknownOnly}`)).cost.knownMicros).toBeNull();
  });
});

describe("redaction", () => {
  it("removes secrets before they reach the database", async () => {
    const secrets = ["sk-abcdefghijklmnop1234", "hunter2-password", "abcdefgh12345678", "s3cretpw"];
    const res = await h.ingest("/v1/runs", { agentName: `agent ${secrets[0]}`, metadata: { api_key: secrets[1] } });
    const run = res.json().id;
    await h.ingest(
      `/v1/runs/${run}/steps`,
      {
        steps: [
          note("a", {
            input: { password: secrets[1], header: `Bearer ${secrets[2]}`, max_tokens: 10 },
            output: [`postgres://bob:${secrets[3]}@db.example/x`, { note: secrets[0] }],
            error: `failed with ${secrets[0]}`,
          }),
        ],
      },
      key("redact-key-1"),
    );
    await h.ingest(`/v1/runs/${run}/end`, { status: "failed", error: secrets[0] });
    const rows = await h.db.query(
      "SELECT (SELECT json_agg(r) FROM runs r) AS runs, (SELECT json_agg(s) FROM steps s) AS steps, (SELECT json_agg(i) FROM idempotency i) AS idem",
    );
    const dump = JSON.stringify(rows.rows);
    for (const secret of secrets) expect(dump).not.toContain(secret);
    expect((await get(`/v1/runs/${run}/steps`)).steps[0].input.max_tokens).toBe(10);
  });
});

describe("read API", () => {
  it("pages with a cursor and filters, without skipping equal timestamps", async () => {
    const same = "2020-01-01T00:00:00.000Z";
    for (let i = 0; i < 7; i++) await h.newRun(`pager_${i}%`, same);
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: { runs: { id: string }[]; nextCursor: string | null } = await get(
        `/v1/runs?agent=pager_&limit=3${cursor ? `&cursor=${cursor}` : ""}`,
      );
      seen.push(...page.runs.map((r) => r.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toHaveLength(7);
    expect(new Set(seen).size).toBe(7);
    expect((await get("/v1/runs?agent=%25")).runs.every((r: { agentName: string }) => r.agentName.includes("%"))).toBe(true);
    expect((await get("/v1/runs?agent=pager_&status=failed")).runs).toHaveLength(0);
    expect((await h.app.inject({ url: "/v1/runs?cursor=garbage", headers: cookie })).statusCode).toBe(400);
    expect((await h.app.inject({ url: "/v1/runs?limit=1000", headers: cookie })).statusCode).toBe(400);

    const run = seen[0]!;
    await h.ingest(`/v1/runs/${run}/steps`, { steps: [note("a"), note("b"), note("c")] }, key("page-steps"));
    const page = await get(`/v1/runs/${run}/steps?limit=2`);
    expect(page.nextCursor).toBe(2);
    expect((await get(`/v1/runs/${run}/steps?after=2`)).steps.map((s: { id: string }) => s.id)).toEqual(["c"]);
  });
});

describe("live updates", () => {
  it("pushes the id of a changed run over SSE", async () => {
    const base = await h.app.listen({ host: "127.0.0.1", port: 0 });
    const abort = new AbortController();
    const res = await fetch(`${base}/v1/events`, { headers: cookie, signal: abort.signal });
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const reader = res.body!.getReader();
    await reader.read(); // the retry line
    const run = await h.newRun("live");
    const chunk = new TextDecoder().decode((await reader.read()).value);
    expect(chunk).toContain(`data: {"id":"${run}"}`);
    abort.abort();
  });
});

describe("OpenAPI", () => {
  it("matches the committed document", async () => {
    const committed = JSON.parse(readFileSync(new URL("../../../docs/openapi.json", import.meta.url), "utf8"));
    expect((await h.app.inject({ url: "/openapi.json" })).json()).toEqual(committed);
  });
});
