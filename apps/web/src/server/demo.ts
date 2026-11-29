import { env } from "cloudflare:workers";
import { createDb, type Database, runBatch } from "./db";
import { demoRetentionStatements } from "./statements";

/** How long a demo response may be kept, in milliseconds: a day. */
export const DEMO_RESPONSE_MS = 24 * 60 * 60 * 1000;

/** Whether this is the public demo of made-up forms. */
export function demoMode(): boolean {
	return env.FORMS_DEMO === "1";
}

/** The site key the demo's Start pages render, or nothing where no check is needed. */
export function turnstileSiteKey(): string | undefined {
	return demoMode() ? env.TURNSTILE_SITE_KEY : undefined;
}

/**
 * Removes what the demo has kept long enough. Responses are deleted once they are a day old.
 * What a form keeps apart has no time by design, and adding one would pair it more closely with
 * its response, so the demo deletes every such answer on each run instead: sooner, never later.
 */
export async function deleteExpiredDemoResponses(
	db: Database = createDb(env.DB),
	now = Date.now(),
): Promise<void> {
	await runBatch(db, demoRetentionStatements(now - DEMO_RESPONSE_MS));
}
