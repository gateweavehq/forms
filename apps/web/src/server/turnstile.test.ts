import { afterEach, describe, expect, it, vi } from "vitest";
import turnstileTestKeys from "../lib/turnstile-test-keys.json";
import { turnstilePasses } from "./turnstile";

const passSecret = turnstileTestKeys.alwaysPass.secretKey;

function stubSiteverify(answer: unknown) {
	vi.stubGlobal(
		"fetch",
		vi.fn(async () => new Response(JSON.stringify(answer), { status: 200 })),
	);
}

afterEach(() => vi.unstubAllGlobals());

describe("turnstilePasses", () => {
	// Cloudflare's always-pass test token reports example.com, whatever page served it.
	const testTokenAnswer = { success: true, hostname: "example.com" };

	it("skips the hostname check for the always-pass test secret only in an explicit local or staging mode", async () => {
		stubSiteverify(testTokenAnswer);
		for (const mode of ["local", "staging"]) {
			expect(
				await turnstilePasses(passSecret, "token", "forms.example.com", {
					GATEWEAVE_ENVIRONMENT: mode,
				}),
			).toBe(true);
		}
	});

	it("keeps the hostname check for the always-pass test secret when the mode is unset or unknown", async () => {
		stubSiteverify(testTokenAnswer);
		expect(await turnstilePasses(passSecret, "token", "forms.example.com")).toBe(false);
		expect(await turnstilePasses(passSecret, "token", "forms.example.com", {})).toBe(false);
		expect(
			await turnstilePasses(passSecret, "token", "forms.example.com", {
				GATEWEAVE_ENVIRONMENT: "cluod",
			}),
		).toBe(false);
		expect(
			await turnstilePasses(passSecret, "token", "forms.example.com", {
				GATEWEAVE_ENVIRONMENT: "cloud",
			}),
		).toBe(false);
	});

	it("still requires a passing answer and the right action for real keys", async () => {
		stubSiteverify({ success: true, action: "start-response", hostname: "forms.example.com" });
		expect(await turnstilePasses("real-secret", "token", "forms.example.com")).toBe(true);
		stubSiteverify({ success: true, action: "start-response", hostname: "elsewhere.example.com" });
		expect(await turnstilePasses("real-secret", "token", "forms.example.com")).toBe(false);
		stubSiteverify({ success: true, hostname: "forms.example.com" });
		expect(await turnstilePasses("real-secret", "token", "forms.example.com")).toBe(false);
	});
});
