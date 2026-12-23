import { fileURLToPath } from "node:url";
import { z } from "zod";

const secret = z
  .string()
  .min(24, "must be at least 24 characters")
  .regex(/^[\x21-\x7e]+$/, "must be printable ASCII without spaces");

const optional = z.preprocess((v) => (v === "" ? undefined : v), z.string().optional());

const Env = z.object({
  DATABASE_URL: z.string().min(1),
  INGEST_TOKEN: secret,
  USER_TOKEN: secret,
  HOST: z.string().default("127.0.0.1"),
  PORT: z.coerce.number().int().min(0).max(65535).default(18790),
  COOKIE_SECURE: z.enum(["true", "false"]).default("false"),
  PRICES_FILE: optional,
  WEB_DIR: optional,
  WARDEN_URL: optional,
  WARDEN_TOKEN: optional,
});

export interface Config {
  databaseUrl: string;
  ingestToken: string;
  userToken: string;
  host: string;
  port: number;
  cookieSecure: boolean;
  pricesFile: string;
  webDir: string;
  warden: { url: string; token: string } | null;
}

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = Env.safeParse(env);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
    throw new Error(`invalid configuration: ${problems.join("; ")}`);
  }
  const e = parsed.data;
  if (e.INGEST_TOKEN === e.USER_TOKEN) throw new Error("INGEST_TOKEN and USER_TOKEN must differ");
  let warden: Config["warden"] = null;
  if (e.WARDEN_URL || e.WARDEN_TOKEN) {
    if (!e.WARDEN_URL || !e.WARDEN_TOKEN) throw new Error("set both WARDEN_URL and WARDEN_TOKEN, or neither");
    const url = new URL(e.WARDEN_URL);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
      throw new Error("WARDEN_URL must be a plain http(s) URL");
    }
    warden = { url: url.origin, token: e.WARDEN_TOKEN };
  }
  return {
    databaseUrl: e.DATABASE_URL,
    ingestToken: e.INGEST_TOKEN,
    userToken: e.USER_TOKEN,
    host: e.HOST,
    port: e.PORT,
    cookieSecure: e.COOKIE_SECURE === "true",
    pricesFile: e.PRICES_FILE ?? here("../../../config/prices.example.json"),
    webDir: e.WEB_DIR ?? here("../../web/dist"),
    warden,
  };
}
