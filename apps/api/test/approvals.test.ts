import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeWarden, type Harness, pending, setup, WARDEN_TOKEN } from "./support.js";

let warden: Awaited<ReturnType<typeof fakeWarden>>;
let h: Harness;
let cookie: { cookie: string };
let write: Record<string, string>;

beforeAll(async () => {
  warden = await fakeWarden();
  h = await setup({ warden: { url: warden.url, token: WARDEN_TOKEN } });
  const session = await h.login();
  cookie = session.cookie;
  write = { ...cookie, "x-csrf-token": session.csrf };
});
afterAll(async () => {
  await h.close();
  await warden.stop().catch(() => undefined);
});

const decide = (payload: object, headers = write, id = pending.id) =>
  h.app.inject({ method: "POST", url: `/v1/approvals/${id}/decision`, headers, payload });

describe("mcp-warden proxy", () => {
  it("lists approvals without ever showing the warden token", async () => {
    const res = await h.app.inject({ url: "/v1/approvals?status=pending", headers: cookie });
    expect(res.json()).toMatchObject({ configured: true, approvals: [{ id: pending.id }] });
    expect(res.body + JSON.stringify(res.headers)).not.toContain(WARDEN_TOKEN);
  });

  it("does not decide without session and CSRF token", async () => {
    const before = warden.state.calls.length;
    expect((await decide({ decision: "reject" }, {})).statusCode).toBe(401);
    expect((await decide({ decision: "reject" }, cookie)).statusCode).toBe(403);
    expect(warden.state.calls).toHaveLength(before);
  });

  it("rejects in one step, approves only with the hash of the reviewed arguments", async () => {
    expect((await decide({ decision: "reject" })).json().status).toBe("rejected");
    expect((await decide({ decision: "approve" })).statusCode).toBe(409);
    expect((await decide({ decision: "approve", argsHash: "b".repeat(64) })).statusCode).toBe(409);
    expect((await decide({ decision: "approve", argsHash: pending.args_hash })).json().status).toBe("approved");
    const sent = warden.state.calls.filter((c) => c.method === "POST").map((c) => JSON.parse(c.body).decision);
    expect(sent).toEqual(["reject", "approve"]);
  });

  it("does not forward an id that could change the upstream path", async () => {
    const before = warden.state.calls.length;
    for (const id of ["..%2Faudit", "abc", `${pending.id}%3Fx=1`]) {
      expect((await decide({ decision: "reject" }, write, id)).statusCode).toBe(400);
    }
    expect(warden.state.calls).toHaveLength(before);
  });

  it("passes on 409 and 404", async () => {
    warden.state.closed = true;
    const res = await decide({ decision: "reject" });
    expect([res.statusCode, res.json().error]).toEqual([409, "approval_closed"]);
    warden.state.closed = false;
    expect((await decide({ decision: "reject" }, write, "0".repeat(16))).statusCode).toBe(404);
  });

  it("answers 502 for a nonsense reply and when warden is down", async () => {
    warden.state.broken = true;
    const bad = await h.app.inject({ url: "/v1/approvals", headers: cookie });
    expect([bad.statusCode, bad.json().error]).toEqual([502, "warden_bad_response"]);
    await warden.stop();
    const down = await h.app.inject({ url: "/v1/approvals", headers: cookie });
    expect([down.statusCode, down.json().error]).toEqual([502, "warden_unavailable"]);
    expect((await decide({ decision: "reject" })).statusCode).toBe(502);
  });
});

describe("other warden states", () => {
  it("says when the token is refused, or when nothing is configured", async () => {
    const other = await fakeWarden();
    const refused = await setup({ warden: { url: other.url, token: "the-wrong-token-000000" } });
    const plain = await setup();
    const a = await refused.app.inject({ url: "/v1/approvals", headers: (await refused.login()).cookie });
    expect([a.statusCode, a.json().error]).toEqual([502, "warden_refused"]);
    const b = await plain.app.inject({ url: "/v1/approvals", headers: (await plain.login()).cookie });
    expect(b.json()).toEqual({ configured: false, approvals: [] });
    await refused.close();
    await plain.close();
    await other.stop();
  });
});
