import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { createDb, migrate } from "./db.js";

const config = loadConfig();
const db = createDb(config.databaseUrl);
await migrate(db);
const app = await buildApp(config, db, { logger: true });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void app.close().then(() => db.end());
  });
}

await app.listen({ host: config.host, port: config.port });
