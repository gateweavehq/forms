import * as v from "valibot";
import turnstileTestKeys from "../lib/turnstile-test-keys.json";

const SITE_VERIFY = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const TEST_SITE_KEYS = new Set<string>(
	Object.values(turnstileTestKeys).map(({ siteKey }) => siteKey),
);
const TEST_SECRET_KEYS = new Set<string>(
	Object.values(turnstileTestKeys).map(({ secretKey }) => secretKey),
);
const TEST_KEYS = new Set<string>([...TEST_SITE_KEYS, ...TEST_SECRET_KEYS]);

/**
 * Whether the deployment may use Cloudflare's published test keys: only a mode that is
 * explicitly local or staging. Anything else, including an unset or unknown value, is
 * production — a missing variable never weakens the check.
 */
function turnstileTestMode(env: { GATEWEAVE_ENVIRONMENT?: string }): boolean {
	return env.GATEWEAVE_ENVIRONMENT === "local" || env.GATEWEAVE_ENVIRONMENT === "staging";
}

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
	if (env.FORMS_DEMO !== "1" || turnstileTestMode(env)) return;
	const testSiteKey = env.TURNSTILE_SITE_KEY && TEST_KEYS.has(env.TURNSTILE_SITE_KEY);
	const testSecretKey = env.TURNSTILE_SECRET_KEY && TEST_KEYS.has(env.TURNSTILE_SECRET_KEY);
	if (testSiteKey || testSecretKey) {
		throw new Error("Turnstile test keys cannot run in the public demo");
	}
}
const answerSchema = v.object({
	success: v.boolean(),
	action: v.optional(v.string()),
	hostname: v.optional(v.string()),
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
	env: { GATEWEAVE_ENVIRONMENT?: string } = {},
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
		const answer = v.parse(answerSchema, await response.json());
		// Cloudflare's always-pass test token has no action and reports example.com, whatever
		// page served it. Only that exact published test secret skips the real widget's checks,
		// and only in a deployment whose mode is explicitly local or staging.
		const alwaysPassTestKey =
			turnstileTestMode(env) && secret === turnstileTestKeys.alwaysPass.secretKey;
		return (
			answer.success &&
			(alwaysPassTestKey || (answer.action === "start-response" && answer.hostname === hostname))
		);
	} catch {
		return undefined;
	}
}
