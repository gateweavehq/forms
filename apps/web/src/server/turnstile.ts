import { z } from "zod";
import turnstileTestKeys from "../lib/turnstile-test-keys.json";

const SITE_VERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const TEST_SITE_KEYS = new Set<string>([
	turnstileTestKeys.alwaysPass.siteKey,
	turnstileTestKeys.alwaysFail.siteKey,
]);
const TEST_SECRET_KEYS = new Set<string>([
	turnstileTestKeys.alwaysPass.secretKey,
	turnstileTestKeys.alwaysFail.secretKey,
	turnstileTestKeys.timeoutOrDuplicate.secretKey,
]);

/**
 * Throws before the public demo answers on a published test key. Both values are write-only
 * Worker secrets there, so the deploy can inspect only their names; this is the check that
 * catches a wrong value after it has been set.
 */
export function refuseProductionDemoTurnstileTestKeys(env: {
	FORMS_DEMO?: string;
	GATEWEAVE_ENVIRONMENT?: string;
	TURNSTILE_SITE_KEY?: string;
	TURNSTILE_SECRET_KEY?: string;
}): void {
	if (env.FORMS_DEMO !== "1" || env.GATEWEAVE_ENVIRONMENT !== "cloud") return;
	const testSiteKey = env.TURNSTILE_SITE_KEY && TEST_SITE_KEYS.has(env.TURNSTILE_SITE_KEY);
	const testSecretKey = env.TURNSTILE_SECRET_KEY && TEST_SECRET_KEYS.has(env.TURNSTILE_SECRET_KEY);
	if (testSiteKey || testSecretKey) {
		throw new Error("Turnstile test keys cannot run in the public demo");
	}
}
const answerSchema = z.object({
	success: z.boolean(),
	action: z.string().optional(),
	hostname: z.string().optional(),
});

/**
 * Asks Cloudflare whether a Turnstile token is good. No network address is sent: Forms does not
 * read it, and Cloudflare's edge already sees the request. `undefined` means the check itself
 * could not be made, which is the deployment's problem and not the respondent's token.
 */
export async function turnstilePasses(
	secret: string,
	token: string,
	hostname: string,
): Promise<boolean | undefined> {
	let response: Response;
	try {
		response = await fetch(SITE_VERIFY, {
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({ secret, response: token }),
			redirect: "manual",
			signal: AbortSignal.timeout(5_000),
		});
	} catch {
		return undefined;
	}
	if (!response.ok) return undefined;
	try {
		const answer = answerSchema.parse(await response.json());
		// Cloudflare's always-pass test token has no action and reports example.com, whatever
		// page served it. Only that exact published test secret skips the real widget's checks.
		const alwaysPassTestKey = secret === turnstileTestKeys.alwaysPass.secretKey;
		return (
			answer.success &&
			(alwaysPassTestKey || (answer.action === "start-response" && answer.hostname === hostname))
		);
	} catch {
		return undefined;
	}
}
