import assert from "node:assert/strict";
import test from "node:test";
import {
	assertDemoDeployMode,
	assertNoConfiguredTestKeys,
	smokeDemoTurnstile,
	turnstileBuildMarkerIn,
	turnstileSiteKeysIn,
} from "./turnstile-smoke.mjs";

const passSite = "1x00000000000000000000AA";
const passSecret = "1x0000000000000000000000000000000AA";
const realKey = "0x4AAAAAAB1234567890abcd";
const widget = (key) => `<div class="min-h" data-testid="turnstile" data-sitekey="${key}"></div>`;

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

test("invisible test keys and cross-pasted published keys are refused", () => {
	for (const key of ["1x00000000000000000000BB", "2x00000000000000000000BB"]) {
		assert.throws(() => assertNoConfiguredTestKeys({ TURNSTILE_SITE_KEY: key }));
		assert.throws(() => assertNoConfiguredTestKeys({ TURNSTILE_SECRET_KEY: key }));
	}
	assert.throws(() => assertNoConfiguredTestKeys({ TURNSTILE_SECRET_KEY: passSite }));
	assert.throws(() => assertNoConfiguredTestKeys({ TURNSTILE_SITE_KEY: passSecret }));
});

test("accepts real-looking keys", () => {
	assertNoConfiguredTestKeys({ TURNSTILE_SITE_KEY: realKey, TURNSTILE_SECRET_KEY: "real-secret" });
});

test("extracts only the key on Forms' own Turnstile host", () => {
	assert.deepEqual(turnstileSiteKeysIn(widget(realKey)), [realKey]);
	assert.deepEqual(turnstileSiteKeysIn(`<script nonce="${realKey}"></script>`), []);
	assert.deepEqual(turnstileSiteKeysIn(`key \\"${realKey}\\"`), []);
	assert.deepEqual(turnstileSiteKeysIn('<div data-testid="turnstile" data-sitekey=""></div>'), []);
});

test("accepts a demo page with a real key", async () => {
	await smokeDemoTurnstile(
		"https://forms-demo.example.test",
		async () => new Response(widget(realKey)),
		1,
	);
});

test("refuses a demo page with a test key or no key", async () => {
	await assert.rejects(
		smokeDemoTurnstile("https://x", async () => new Response(widget(passSite)), 1),
		(error) => !error.message.includes(passSite),
	);
	await assert.rejects(
		smokeDemoTurnstile("https://x", async () => new Response("no widget"), 1),
		/no Turnstile site key/,
	);
});

test("a transient connection failure is retried", async () => {
	let calls = 0;
	await smokeDemoTurnstile(
		"https://forms-demo.example.test",
		async () => {
			calls += 1;
			if (calls === 1) throw new TypeError("fetch failed");
			return new Response(widget(realKey));
		},
		2,
	);
	assert.equal(calls, 2);
});

const withMarker = (marker, body) =>
	`<html><head><meta name="gateweave-build" content="${marker}"></head><body>${body}</body></html>`;

test("reads the build marker from a page head", () => {
	assert.equal(turnstileBuildMarkerIn(withMarker("abc123", "")), "abc123");
	assert.equal(turnstileBuildMarkerIn(widget(realKey)), undefined);
});

test("the smoke waits for the build it deployed rather than pass on the one before", async () => {
	const noSleep = () => Promise.resolve();
	let calls = 0;
	await smokeDemoTurnstile(
		"https://forms-demo.example.test",
		async () => {
			calls += 1;
			return new Response(withMarker(calls === 1 ? "old-build" : "new-build", widget(realKey)));
		},
		3,
		{ expectedBuild: "new-build", sleep: noSleep },
	);
	assert.equal(calls, 2);
});

test("the smoke refuses when the deployed build never appears", async () => {
	const noSleep = () => Promise.resolve();
	await assert.rejects(
		smokeDemoTurnstile(
			"https://x",
			async () => new Response(withMarker("old-build", widget(realKey))),
			2,
			{ expectedBuild: "new-build", sleep: noSleep },
		),
		/deployed build/,
	);
});

test("the demo deploy mode assertion stops a missing or mistyped production mode", () => {
	assertDemoDeployMode({ GATEWEAVE_ENVIRONMENT: "cloud" });
	for (const vars of [
		{},
		{ GATEWEAVE_ENVIRONMENT: "cluod" },
		{ GATEWEAVE_ENVIRONMENT: "local" },
		undefined,
	]) {
		assert.throws(
			() => assertDemoDeployMode(vars),
			(error) => error.message.includes("GATEWEAVE_ENVIRONMENT") && error.message.includes("cloud"),
		);
	}
});
