// How many test servers a run has, and which one belongs to the worker that asks.
import { resolve } from "node:path";
import { serverPort, workerCount, workerIndex } from "./own-servers.ts";

export const ROOT = resolve(import.meta.dirname, "..");

// Port 4771 keeps clear of `bun run dev` (4770). FORMS_E2E_PORT moves it (4772 to 4779), so two
// checkouts can run the tests at once. The next workers' servers are at 4871, 4971 and so on.
export const BASE_PORT = Number(process.env.FORMS_E2E_PORT) || 4771;

/** FORMS_E2E_WORKERS overrides what the machine is given. */
export const WORKERS = workerCount("FORMS_E2E_WORKERS");

/** This worker's own server. */
export const PORT = serverPort(BASE_PORT, workerIndex(WORKERS));
