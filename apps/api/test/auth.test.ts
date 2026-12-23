import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Harness, INGEST, setup, USER } from "./support.js";

let h: Harness;
beforeAll(async () => {
  h = await setup();
});
afterAll(() => h.close());

describe("tokens and sessions", () => {
  it("keeps the ingest token and the user token apart", async () => {
    for (const token of [undefined, "wrong", USER]) {
      const res = await h.app.inject({
        method: "POST",
        url: "/v1/runs",
        headers: token ? { authorization: `Bearer ${token}` } : {},
        payload: { agentName: "x" },
      });
      expect(res.statusCode).toBe(401);
    }
    for (const headers of [{}, { authorization: `Bearer ${INGEST}` }, { authorization: `Bearer ${USER}` }]) {
      for (const url of ["/v1/runs", "/v1/approvals", "/v1/events", "/v1/session"]) {
        expect((await h.app.inject({ url, headers })).statusCode).toBe(401);
      }
    }
  });

  it("exchanges the user token for an HttpOnly, SameSite=Strict cookie", async () => {
    const wrong = await h.app.inject({ method: "POST", url: "/v1/session", payload: { token: INGEST } });
    expect(wrong.statusCode).toBe(401);
    expect(wrong.cookies).toHaveLength(0);
    const { raw, cookie } = await h.login();
    expect(raw.httpOnly).toBe(true);
    expect(raw.sameSite).toBe("Strict");
    expect((await h.app.inject({ url: "/v1/runs", headers: cookie })).statusCode).toBe(200);
    const stored = await h.db.query("SELECT * FROM sessions");
    expect(JSON.stringify(stored.rows)).not.toContain(raw.value);
  });

  it("requires the CSRF token and a matching Origin on writes", async () => {
    const { cookie, csrf } = await h.login("10.0.0.2");
    const logout = (headers: Record<string, string>) => h.app.inject({ method: "DELETE", url: "/v1/session", headers });
    expect((await logout(cookie)).statusCode).toBe(403);
    expect((await logout({ ...cookie, "x-csrf-token": "guess" })).statusCode).toBe(403);
    expect((await logout({ ...cookie, "x-csrf-token": csrf, origin: "http://evil.example" })).statusCode).toBe(403);
    expect((await logout({ ...cookie, "x-csrf-token": csrf, origin: "null" })).statusCode).toBe(403);
    expect((await logout({ ...cookie, "x-csrf-token": csrf })).statusCode).toBe(204);
    expect((await h.app.inject({ url: "/v1/runs", headers: cookie })).statusCode).toBe(401);
  });

  it("limits login attempts", async () => {
    const attempt = () =>
      h.app.inject({ method: "POST", url: "/v1/session", payload: { token: "nope" }, remoteAddress: "10.9.9.9" });
    for (let i = 0; i < 5; i++) expect((await attempt()).statusCode).toBe(401);
    expect((await attempt()).statusCode).toBe(429);
  });

  it("sends a strict CSP", async () => {
    const res = await h.app.inject({ url: "/openapi.json" });
    expect(res.headers["content-security-policy"]).toContain("script-src 'self'");
    expect(res.headers["content-security-policy"]).not.toContain("unsafe");
  });
});
