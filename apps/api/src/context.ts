import type { Auth } from "./auth.js";
import type { Config } from "./config.js";
import type { Db } from "./db.js";
import type { RunEvents } from "./events.js";
import type { PriceTable } from "./pricing.js";

export interface Context {
  config: Config;
  db: Db;
  auth: Auth;
  events: RunEvents;
  prices: PriceTable;
}
