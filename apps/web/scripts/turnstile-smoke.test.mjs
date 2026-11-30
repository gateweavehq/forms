import assert from "node:assert/strict";
import test from "node:test";
import {
	assertNoConfiguredTestKeys,
	smokeDemoTurnstile,
	turnstileSiteKeysIn,
} from "./turnstile-smoke.mjs";

const passSite = "1x00000000000000000000AA";
const passSecret = "1x0000000000000000000000000000000AA";
const realKey = "0x4AAAAAAB1234567890abcd";

test("refuses a configured test key without printing it", () => {
	assert.throws(
		() => assertNoConfiguredTestKeys({ TURNSTILE_SITE_KEY: passSite }),
		(error) => error.message.includes("TURNSTILE_SITE_KEY") && !error.message.includes(passSite),
	);
	assert.throws(
		() => assertNoConfiguredTestKeys({ TURNSTILE_SECRET_KEY: passSecret }),
		(error) => !error.message.includes(passSecret),
	);
	assert.throws(
		() => assertNoConfiguredTestKeys({ TURNSTILE_SITE_KEY: "3x00000000000000000000FF" }),
		(error) => error.message.includes("TURNSTILE_SITE_KEY") && !error.message.includes("3x000"),
	);
});

test("accepts real-looking keys", () => {
	assertNoConfiguredTestKeys({ TURNSTILE_SITE_KEY: realKey, TURNSTILE_SECRET_KEY: "real-secret" });
});

test("extracts site keys", () => {
	assert.deepEqual(turnstileSiteKeysIn(`key \\"${realKey}\\"`), [realKey]);
});

test("accepts a demo page with a real key", async () => {
	await smokeDemoTurnstile(
		"https://forms-demo.example.test",
		async () => new Response(`turnstile \\"${realKey}\\"`),
		1,
	);
});

test("refuses a demo page with a test key or no key", async () => {
	await assert.rejects(
		smokeDemoTurnstile("https://x", async () => new Response(passSite), 1),
		(error) => !error.message.includes(passSite),
	);
	await assert.rejects(
		smokeDemoTurnstile("https://x", async () => new Response("no widget"), 1),
		/no Turnstile site key/,
	);
});
