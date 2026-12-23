import { EventEmitter } from "node:events";

/** In-process only: with several API instances this would need PostgreSQL LISTEN/NOTIFY. */
export class RunEvents extends EventEmitter<{ run: [string] }> {}
