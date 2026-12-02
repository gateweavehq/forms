// Guards and smokes the public demo's Turnstile key. The two values are Worker secrets, so an
// existing deployment's values cannot be inspected; the runtime refusal and this page smoke are
// the checks that remain.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const keys = JSON.parse(
	readFileSync(fileURLToPath(new URL("../src/lib/turnstile-test-keys.json", import.meta.url))),
);
const TEST_SITE_KEYS = new Set(Object.values(keys).map(({ siteKey }) => siteKey));
const TEST_SECRET_KEYS = new Set(Object.values(keys).map(({ secretKey }) => secretKey));
const TEST_KEYS = new Set([...TEST_SITE_KEYS, ...TEST_SECRET_KEYS]);

/** Refuses a test key visible to the deploy without printing it. */

/** Turnstile-looking values from a selected Wrangler environment's plain-text vars. */
export function configuredTurnstileKeys(vars) {
	return Object.fromEntries(
		Object.entries(vars ?? {}).filter(
			([name, value]) =>
				(name.endsWith("SITE_KEY") || name.endsWith("SECRET_KEY")) && typeof value === "string",
		),
	);
}

export function assertNoConfiguredTestKeys(values) {
	const offenders = Object.entries(values).filter(
		([name, value]) =>
			value && (name.endsWith("SITE_KEY") || name.endsWith("SECRET_KEY")) && TEST_KEYS.has(value),
	);
	if (offenders.length) {
		throw new Error(
			`Demo Turnstile uses a published test key: ${offenders.map(([name]) => name).join(", ")}`,
		);
	}
}

/**
 * The public site keys on Forms' own Turnstile hosts. The widget is explicit-rendered, so the
 * component exposes its public key as a data attribute for this deploy check; arbitrary
 * key-shaped script nonces or other text are not evidence of a widget.
 */
export function turnstileSiteKeysIn(html) {
	const keysInPage = [];
	for (const tag of html.matchAll(/<div\b[^>]*data-testid=["']turnstile["'][^>]*>/gi)) {
		const match = /\bdata-sitekey=(["'])(?<key>[0-9A-Za-z_-]{10,})\1/.exec(tag[0]);
		if (match?.groups?.key) keysInPage.push(match.groups.key);
	}
	return keysInPage;
}

/** The build marker the deploy script puts in every page head. */
export function turnstileBuildMarkerIn(html) {
	const tag = /<meta\b[^>]*name=["']gateweave-build["'][^>]*>/i.exec(html)?.[0];
	return tag ? /\bcontent=["']([^"']+)["']/i.exec(tag)?.[1] : undefined;
}

export async function smokeDemoTurnstile(
	origin,
	fetcher = fetch,
	attempts = 12,
	{ expectedBuild, sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {},
) {
	let lastStatus = 0;
	let lastError;
	for (let attempt = 0; attempt < attempts; attempt++) {
		let response;
		try {
			response = await fetcher(`${origin}/f/home-baking`, {
				redirect: "manual",
				headers: { "cache-control": "no-cache" },
			});
		} catch (error) {
			lastError = error;
			await sleep(2_500);
			continue;
		}
		if (!response.ok) {
			lastStatus = response.status;
			lastError = undefined;
			await sleep(2_500);
			continue;
		}
		const text = await response.text();
		// The page the smoke checks must be the build this deploy just made: without the marker
		// the smoke can pass on the previous deploy and prove nothing about the new one.
		if (expectedBuild && turnstileBuildMarkerIn(text) !== expectedBuild) {
			lastError = undefined;
			await sleep(2_500);
			continue;
		}
		const keysInPage = turnstileSiteKeysIn(text);
		if (keysInPage.some((key) => TEST_KEYS.has(key))) {
			throw new Error("The public demo serves a published Turnstile test key");
		}
		if (keysInPage.length === 0) {
			throw new Error("The public demo serves no Turnstile site key");
		}
		return;
	}
	throw new Error(
		lastError
			? "The public demo could not be reached after deployment"
			: `The public demo did not answer the deployed build after deployment (last status ${lastStatus})`,
	);
}

/** Stops a demo deploy whose mode variable is missing or mistyped, before the build goes out. */
export function assertDemoDeployMode(vars) {
	if (vars?.GATEWEAVE_ENVIRONMENT !== "cloud") {
		throw new Error('The demo deploy must set GATEWEAVE_ENVIRONMENT to "cloud" in wrangler.jsonc');
	}
}
