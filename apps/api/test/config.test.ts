import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";

const env = {
  DATABASE_URL: "postgres://x",
  INGEST_TOKEN: "i".repeat(24),
  USER_TOKEN: "u".repeat(24),
};

describe("configuration", () => {
  it("refuses weak, equal or half-configured secrets", () => {
    expect(() => loadConfig({ ...env, USER_TOKEN: "short" })).toThrow("USER_TOKEN");
    expect(() => loadConfig({ ...env, USER_TOKEN: env.INGEST_TOKEN })).toThrow("differ");
    expect(() => loadConfig({ ...env, WARDEN_URL: "http://127.0.0.1:8765" })).toThrow("both");
    expect(() => loadConfig({ ...env, WARDEN_URL: "file:///etc", WARDEN_TOKEN: "t" })).toThrow("http");
    expect(loadConfig({ ...env, WARDEN_URL: "", WARDEN_TOKEN: "" }).warden).toBeNull();
  });
});
