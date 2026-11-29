// Guards and smokes the public demo's Turnstile key. The two values are Worker secrets, so an
// existing deployment's values cannot be inspected; the runtime refusal and this page smoke are
// the checks that remain.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const keys = JSON.parse(
	readFileSync(fileURLToPath(new URL("../src/lib/turnstile-test-keys.json", import.meta.url))),
);
const TEST_SITE_KEYS = new Set([keys.alwaysPass.siteKey, keys.alwaysFail.siteKey]);
const TEST_SECRET_KEYS = new Set([
	keys.alwaysPass.secretKey,
	keys.alwaysFail.secretKey,
	keys.timeoutOrDuplicate.secretKey,
]);
const TEST_KEYS = new Set([...TEST_SITE_KEYS, ...TEST_SECRET_KEYS]);

/** Refuses a test key visible to the deploy without printing it. */
export function assertNoConfiguredTestKeys(values) {
	const offenders = Object.entries(values).filter(
		([name, value]) =>
			value &&
			((name.endsWith("SITE_KEY") && TEST_SITE_KEYS.has(value)) ||
				(name.endsWith("SECRET_KEY") && TEST_SECRET_KEYS.has(value))),
	);
	if (offenders.length) {
		throw new Error(
			`Demo Turnstile uses a published test key: ${offenders.map(([name]) => name).join(", ")}`,
		);
	}
}

/** The Turnstile-looking site keys in a page, without printing their values. */
export function turnstileSiteKeysIn(html) {
	return [...html.matchAll(/\b[0123]x[0-9A-Za-z_-]{10,}\b/g)].map((match) => match[0]);
}

export async function smokeDemoTurnstile(origin, fetcher = fetch, attempts = 12) {
	let lastStatus = 0;
	for (let attempt = 0; attempt < attempts; attempt++) {
		const response = await fetcher(`${origin}/f/home-baking`, {
			redirect: "manual",
			headers: { "cache-control": "no-cache" },
		});
		if (!response.ok) {
			lastStatus = response.status;
			await new Promise((resolve) => setTimeout(resolve, 2_500));
			continue;
		}
		const keysInPage = turnstileSiteKeysIn(await response.text());
		if (keysInPage.some((key) => TEST_KEYS.has(key))) {
			throw new Error("The public demo serves a published Turnstile test key");
		}
		if (keysInPage.length === 0) {
			throw new Error("The public demo serves no Turnstile site key");
		}
		return;
	}
	throw new Error(
		`The public demo did not answer 200 after deployment (last status ${lastStatus})`,
	);
}
