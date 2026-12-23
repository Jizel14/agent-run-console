// Prints the OpenAPI document. No database or secrets are needed: no route is called.
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createDb } from "./db.js";

const config = loadConfig({
  DATABASE_URL: "postgres://unused",
  INGEST_TOKEN: "openapi-placeholder-ingest-token",
  USER_TOKEN: "openapi-placeholder-user-token00",
});
const db = createDb(config.databaseUrl);
const app = await buildApp(config, db);
await app.ready();
process.stdout.write(JSON.stringify(app.swagger(), null, 2) + "\n");
await app.close();
await db.end();
