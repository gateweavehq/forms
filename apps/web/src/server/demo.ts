import { env } from "cloudflare:workers";
import { createDb, type Database, runBatch } from "./db";
import { demoRetentionStatements } from "./statements";

/** How long a demo response may be kept, in milliseconds: a day. */
export const DEMO_RESPONSE_MS = 24 * 60 * 60 * 1000;

/** Responses deleted by one batch, and batches in one run. */
const RETENTION_BATCH = 500;
const RETENTION_BATCHES = 20;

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
 *
 * Both go in parts, each a batch of its own, so that a backlog too large for one batch still
 * shrinks. A run that reaches its last part and still finds it full has failed: something may be
 * older than the demo says it keeps.
 */
export async function deleteExpiredDemoResponses(
	db: Database = createDb(env.DB),
	now = Date.now(),
): Promise<void> {
	const statements = demoRetentionStatements(now - DEMO_RESPONSE_MS, RETENTION_BATCH);
	for (let batch = 0; batch < RETENTION_BATCHES; batch++) {
		const [responses = 0, apart = 0] = (await runBatch(db, statements)).slice(-2);
		if (responses < RETENTION_BATCH && apart < RETENTION_BATCH) return;
	}
	throw new Error("The demo holds more than one run deletes");
}
