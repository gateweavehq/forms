import { afterAll, beforeAll, describe, expect, it } from "vitest";
import turnstileTestKeys from "../src/lib/turnstile-test-keys.json";
import { randomToken, sealEntry } from "../src/server/secret";
import { authPost, newPerson } from "./accounts";
import { type Forms, startForms } from "./forms-worker";
import { shortFeedback } from "./short-feedback";

const json = { "Content-Type": "application/json" };
const settings = {
	FORMS_DEMO: "1",
	TURNSTILE_SITE_KEY: "site-key",
	TURNSTILE_SECRET_KEY: "turnstile-secret",
	TURNSTILE_HOSTNAME: "forms-demo.gateweave.com",
};

let forms: Forms;

beforeAll(async () => {
	forms = await startForms({ settings });
});
afterAll(() => forms.dispose());

function post(path: string, body: unknown) {
	return forms.fetch(path, {
		method: "POST",
		headers: json,
		body: JSON.stringify(body),
	});
}

function start(token?: string) {
	return post("/api/forms/home-baking/responses", {
		device: "desk",
		consent: true,
		...(token ? { turnstile: token } : {}),
	});
}

describe("the public demo", () => {
	it("serves the examples behind its banner", async () => {
		const page = await forms.fetch("/");
		expect(page.status).toBe(200);
		const html = await page.text();
		expect(html).toContain("Made-up forms, answers deleted after a day.");
		expect(html).toContain("home-baking");
		const policy = page.headers.get("Content-Security-Policy") ?? "";
		expect(policy).toContain("script-src 'self' ");
		expect(policy).toContain("https://challenges.cloudflare.com");
		expect(policy).toContain("connect-src 'self' https://challenges.cloudflare.com");
		expect(policy).toContain("frame-src https://challenges.cloudflare.com");
	});

	it("puts its Turnstile check on Start", async () => {
		const page = await forms.fetch("/f/home-baking");
		expect(page.status).toBe(200);
		expect(await page.text()).toContain('data-testid="turnstile"');
	});

	it("provides the demo site key and still requires Turnstile after private entry review", async () => {
		const form = "demo-private-feedback";
		const hash = "1".repeat(64);
		const owner = "demo-feedback-fixture-owner";
		const token = randomToken(32);
		const now = Date.now();
		await forms.db.batch([
			forms.db
				.prepare("INSERT INTO user (id, name, email) VALUES (?, ?, ?)")
				.bind(owner, "Fixture owner", "fixture-owner@example.test"),
			forms.db
				.prepare("INSERT INTO definition (hash, form_id, json, entry_private) VALUES (?, ?, ?, 1)")
				.bind(hash, form, JSON.stringify(shortFeedback(form))),
			forms.db
				.prepare(`INSERT INTO form
				(id, owner_id, title, state, definition_hash, created_at, updated_at,
				entry_mode, entry_seal, entry_generation, entry_expires_at)
				VALUES (?, ?, ?, 'open', ?, ?, ?, 'by-link', ?, 1, ?)`)
				.bind(
					form,
					owner,
					"Made-up quick feedback",
					hash,
					now,
					now,
					await sealEntry(form, 1, token),
					now + 60000,
				),
		]);
		expect((await forms.fetch(`/api/forms/${form}/entry`)).status).toBe(404);
		const protectedReview = await forms.fetch(`/api/forms/${form}/entry`, {
			headers: { Authorization: `Bearer ${token}` },
		});
		expect(protectedReview.status).toBe(200);
		expect(await protectedReview.json()).toMatchObject({
			turnstileSiteKey: "site-key",
			version: hash,
		});
		function startPrivate(turnstile?: string) {
			return forms.fetch(`/api/forms/${form}/responses`, {
				method: "POST",
				headers: { ...json, Authorization: `Bearer ${token}`, "X-Form-Version": hash },
				body: JSON.stringify({ device: "desk", ...(turnstile ? { turnstile } : {}) }),
			});
		}
		expect((await startPrivate()).status).toBe(403);
		expect((await startPrivate("valid-token")).status).toBe(201);
	});

	it("closes sign-up even without an allow-list setting", async () => {
		const response = await authPost(forms, "/sign-up/email", newPerson());
		expect(response.status).toBe(403);
		expect(await response.text()).toContain("SIGN_UP_CLOSED");
	});

	it("does not start a response without a Turnstile token Cloudflare accepts", async () => {
		const before = forms.outbound.length;
		expect((await start()).status).toBe(403);
		expect(forms.outbound.length).toBe(before);

		expect((await start("wrong-token")).status).toBe(403);
		expect(forms.outbound.at(-1)).toBe("https://challenges.cloudflare.com/turnstile/v0/siteverify");

		for (const token of ["wrong-action-token", "wrong-hostname-token"]) {
			expect((await start(token)).status).toBe(403);
		}

		const started = await start("valid-token");
		expect(started.status).toBe(201);
	});

	it("refuses to start while any Turnstile setting is not set", async () => {
		for (const missing of ["TURNSTILE_SITE_KEY", "TURNSTILE_SECRET_KEY", "TURNSTILE_HOSTNAME"]) {
			const present = Object.fromEntries(
				Object.entries(settings).filter(([key]) => key !== missing),
			);
			const unready = await startForms({ settings: present });
			try {
				const response = await unready.fetch("/api/forms/home-baking/responses", {
					method: "POST",
					headers: json,
					body: JSON.stringify({ device: "desk", consent: true, turnstile: "valid-token" }),
				});
				expect(response.status).toBe(503);
			} finally {
				await unready.dispose();
			}
		}
	});

	it("accepts the always-pass test pair locally without weakening real-key checks", async () => {
		const local = await startForms({
			settings: {
				...settings,
				GATEWEAVE_ENVIRONMENT: "local",
				TURNSTILE_SITE_KEY: turnstileTestKeys.alwaysPass.siteKey,
				TURNSTILE_SECRET_KEY: turnstileTestKeys.alwaysPass.secretKey,
			},
		});
		try {
			const response = await local.fetch("/api/forms/home-baking/responses", {
				method: "POST",
				headers: json,
				body: JSON.stringify({ device: "desk", consent: true, turnstile: "XXXX.DUMMY.TOKEN.XXXX" }),
			});
			expect(response.status).toBe(201);
		} finally {
			await local.dispose();
		}
	});

	it("refuses a wrong token with the always-pass test pair", async () => {
		const local = await startForms({
			settings: {
				...settings,
				GATEWEAVE_ENVIRONMENT: "local",
				TURNSTILE_SITE_KEY: turnstileTestKeys.alwaysPass.siteKey,
				TURNSTILE_SECRET_KEY: turnstileTestKeys.alwaysPass.secretKey,
			},
		});
		try {
			const response = await local.fetch("/api/forms/home-baking/responses", {
				method: "POST",
				headers: json,
				body: JSON.stringify({ device: "desk", consent: true, turnstile: "wrong-token" }),
			});
			expect(response.status).toBe(403);
		} finally {
			await local.dispose();
		}
	});

	it.each([
		["always-fail", turnstileTestKeys.alwaysFail.secretKey],
		["timeout-or-duplicate", turnstileTestKeys.timeoutOrDuplicate.secretKey],
	])("refuses Cloudflare's %s test pair before a response starts", async (_name, secretKey) => {
		const local = await startForms({
			settings: { ...settings, GATEWEAVE_ENVIRONMENT: "local", TURNSTILE_SECRET_KEY: secretKey },
		});
		try {
			const response = await local.fetch("/api/forms/home-baking/responses", {
				method: "POST",
				headers: json,
				body: JSON.stringify({ device: "desk", consent: true, turnstile: "XXXX.DUMMY.TOKEN.XXXX" }),
			});
			expect(response.status).toBe(403);
		} finally {
			await local.dispose();
		}
	});

	it("answers the public demo when production has real-looking Turnstile keys", async () => {
		const production = await startForms({
			settings: { ...settings, GATEWEAVE_ENVIRONMENT: "cloud" },
		});
		try {
			expect((await production.fetch("/f/home-baking")).status).toBe(200);
		} finally {
			await production.dispose();
		}
	});

	it("refuses to answer the public demo on any published Turnstile test key", async () => {
		const testKeys: Record<string, string>[] = [
			{ TURNSTILE_SECRET_KEY: turnstileTestKeys.alwaysPass.secretKey },
			{ TURNSTILE_SECRET_KEY: turnstileTestKeys.alwaysFail.secretKey },
			{ TURNSTILE_SECRET_KEY: turnstileTestKeys.timeoutOrDuplicate.secretKey },
			{ TURNSTILE_SITE_KEY: turnstileTestKeys.interactive.siteKey },
			{ TURNSTILE_SITE_KEY: turnstileTestKeys.invisibleAlwaysPass.siteKey },
			{ TURNSTILE_SITE_KEY: turnstileTestKeys.invisibleAlwaysFail.siteKey },
			{ TURNSTILE_SECRET_KEY: turnstileTestKeys.invisibleAlwaysPass.siteKey },
			{ TURNSTILE_SITE_KEY: turnstileTestKeys.alwaysPass.secretKey },
		];
		for (const testKey of testKeys) {
			const production = await startForms({
				settings: {
					...settings,
					GATEWEAVE_ENVIRONMENT: "cloud",
					...testKey,
				},
			});
			try {
				const response = await production.fetch("/f/home-baking");
				expect(response.status).toBeGreaterThanOrEqual(500);
			} finally {
				await production.dispose();
			}
		}
	});

	// An unset or unknown mode is production: a deployment that never named its environment
	// fails closed rather than let a published test key through.
	it.each([
		["unset", null],
		["an unknown", "cluod"],
	])(
		"treats %s mode as production and refuses the demo on a published test key",
		async (_name, mode) => {
			const withoutMode: Record<string, string> = {
				...settings,
				TURNSTILE_SECRET_KEY: turnstileTestKeys.alwaysPass.secretKey,
			};
			if (mode !== null) withoutMode.GATEWEAVE_ENVIRONMENT = mode;
			const production = await startForms({ settings: withoutMode });
			try {
				const response = await production.fetch("/f/home-baking");
				expect(response.status).toBeGreaterThanOrEqual(500);
			} finally {
				await production.dispose();
			}
		},
	);

	it("accepts the always-pass test pair in an explicit staging mode", async () => {
		const staging = await startForms({
			settings: {
				...settings,
				GATEWEAVE_ENVIRONMENT: "staging",
				TURNSTILE_SITE_KEY: turnstileTestKeys.alwaysPass.siteKey,
				TURNSTILE_SECRET_KEY: turnstileTestKeys.alwaysPass.secretKey,
			},
		});
		try {
			const response = await staging.fetch("/api/forms/home-baking/responses", {
				method: "POST",
				headers: json,
				body: JSON.stringify({ device: "desk", consent: true, turnstile: "XXXX.DUMMY.TOKEN.XXXX" }),
			});
			expect(response.status).toBe(201);
		} finally {
			await staging.dispose();
		}
	});

	it("carries the deploy's build marker in every page head", async () => {
		const page = await forms.fetch("/f/home-baking");
		expect(page.status).toBe(200);
		const html = await page.text();
		expect(html).toContain('name="gateweave-build"');
	});

	it("shows a demo-only sign-in notice and no account creation", async () => {
		const page = await forms.fetch("/login");
		expect(page.status).toBe(200);
		const html = await page.text();
		expect(html).toContain("This is the public demo. It takes no accounts");
		expect(html).not.toContain("Create account");
		expect(html).not.toContain("Use the address that is on it");
	});

	it("deletes responses over a day old on its cron, with their answers", async () => {
		const started = await start("valid-token");
		expect(started.status).toBe(201);
		const response = (await started.json()) as { id: string; secret: string };
		const saved = await forms.fetch(`/api/responses/${response.id}/progress`, {
			method: "POST",
			headers: { ...json, Authorization: `Bearer ${response.secret}` },
			body: JSON.stringify({
				answer: { question: "often", value: { option: "weekly" }, activeMs: 1_000 },
			}),
		});
		expect(saved.status).toBe(200);
		expect(
			(await post("/api/forms/home-baking/detached", { answers: { email: "a@example.test" } }))
				.status,
		).toBe(201);

		const now = Date.now();
		const old = now - 24 * 60 * 60 * 1000 - 1;
		await forms.db
			.prepare("UPDATE response SET created_at = ?, updated_at = ? WHERE id = ?")
			.bind(old, old, response.id)
			.run();
		const recent = await start("valid-token");
		expect(recent.status).toBe(201);
		const kept = (await recent.json()) as { id: string };

		await forms.scheduled(now);

		expect(
			await forms.db
				.prepare("SELECT count(*) AS n FROM response WHERE id = ?")
				.bind(response.id)
				.first<{ n: number }>(),
		).toEqual({ n: 0 });
		expect(
			await forms.db
				.prepare("SELECT count(*) AS n FROM answer WHERE response_id = ?")
				.bind(response.id)
				.first<{ n: number }>(),
		).toEqual({ n: 0 });
		expect(
			await forms.db.prepare("SELECT count(*) AS n FROM detached_answer").first<{ n: number }>(),
		).toEqual({ n: 0 });
		expect(
			await forms.db
				.prepare("SELECT count(*) AS n FROM response WHERE id = ?")
				.bind(kept.id)
				.first<{ n: number }>(),
		).toEqual({ n: 1 });
	});

	it("leaves old responses alone anywhere the demo switch is off", async () => {
		const plain = await startForms();
		try {
			const started = await plain.fetch("/api/forms/home-baking/responses", {
				method: "POST",
				headers: json,
				body: JSON.stringify({ device: "desk", consent: true }),
			});
			expect(started.status).toBe(201);
			const response = (await started.json()) as { id: string };
			const now = Date.now();
			const old = now - 24 * 60 * 60 * 1000 - 1;
			await plain.db
				.prepare("UPDATE response SET created_at = ?, updated_at = ? WHERE id = ?")
				.bind(old, old, response.id)
				.run();
			await plain.scheduled(now);
			expect(
				await plain.db
					.prepare("SELECT count(*) AS n FROM response WHERE id = ?")
					.bind(response.id)
					.first<{ n: number }>(),
			).toEqual({ n: 1 });
		} finally {
			await plain.dispose();
		}
	});
});
