import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startStatements } from "../src/server/statements";
import { as, signUp } from "./accounts";
import { type Forms, startForms } from "./forms-worker";
import { shortFeedback } from "./short-feedback";

const owner = "http://localhost:4771";
const respondent = "http://127.0.0.1:4771";
const at = (path: string) => `${respondent}${path}`;
let forms: Forms;

beforeAll(async () => {
	forms = await startForms({ origin: owner, settings: { FORMS_RESPONDENT_ORIGIN: respondent } });
});
afterAll(() => forms.dispose());

describe("respondent origin", () => {
	it.each([
		{ BETTER_AUTH_URL: "", FORMS_RESPONDENT_ORIGIN: respondent },
		{ BETTER_AUTH_URL: owner, FORMS_RESPONDENT_ORIGIN: `${respondent}/wrong` },
		{ BETTER_AUTH_URL: respondent, FORMS_RESPONDENT_ORIGIN: respondent },
	])(
		"refuses requests when the configured origin split is invalid ($FORMS_RESPONDENT_ORIGIN)",
		async (settings) => {
			const app = await startForms({ origin: owner, settings });
			try {
				for (const path of ["/login", "/api/auth/sign-in/email", "/f/home-baking"]) {
					const response = await app.fetch(at(path));
					expect(response.status).toBe(404);
					expect(response.headers.get("Set-Cookie")).toBeNull();
				}
			} finally {
				await app.dispose();
			}
		},
	);

	it("frames only the registered public form, with the same sandbox on the document", async () => {
		const redirect = await forms.fetch(at("/embed/home-baking"));
		expect(redirect.status).toBe(302);
		expect(redirect.headers.get("location")).toBe(at("/f/home-baking"));
		expect(redirect.headers.get("Cache-Control")).toBe("private, no-store");
		expect(redirect.headers.get("Content-Security-Policy")).toContain(`frame-ancestors ${owner}`);
		expect(redirect.headers.get("Content-Security-Policy")).toContain(
			"sandbox allow-scripts allow-same-origin allow-forms",
		);
		const page = await forms.fetch(at("/f/home-baking"));
		expect(page.status).toBe(200);
		const policy = page.headers.get("Content-Security-Policy") ?? "";
		expect(policy).toContain(`frame-ancestors ${owner}`);
		expect(policy).toContain("sandbox allow-scripts allow-same-origin allow-forms");
		expect(page.headers.get("X-Frame-Options")).toBeNull();
		expect(page.headers.get("Cache-Control")).toBe("private, no-store");
		for (const path of ["/f/home-baking/consent", "/f/home-baking/stored"]) {
			const disclosure = await forms.fetch(at(path));
			expect(disclosure.headers.get("Content-Security-Policy")).toContain(
				`frame-ancestors ${owner}`,
			);
		}
	});

	it("rejects owner/auth/RPC paths and forged owner cookies on the respondent host", async () => {
		for (const path of [
			"/forms",
			"/account",
			"/login",
			"/api/auth/sign-in/email",
			"/api/owner/forms",
			"/_serverFn/forged",
		]) {
			const answer = await forms.fetch(at(path), {
				headers: { Cookie: "better-auth.session_token=forged", "Sec-Fetch-Site": "same-origin" },
			});
			expect(answer.status).toBe(404);
			expect(answer.headers.get("Set-Cookie")).toBeNull();
		}
		const forgedSignIn = await forms.fetch(at("/api/auth/sign-in/email"), {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Origin: respondent,
				Cookie: "better-auth.session_token=forged",
			},
			body: JSON.stringify({ email: "test@example.test", password: "forged" }),
		});
		expect(forgedSignIn.status).toBe(404);
		expect(forgedSignIn.headers.get("Set-Cookie")).toBeNull();
		const cors = await forms.fetch(at("/api/forms/home-baking/entry"), {
			headers: { Origin: owner },
		});
		expect(cors.headers.get("Access-Control-Allow-Origin")).toBeNull();
	});

	it("denies framing for unknown paths, unregistered forms and another port", async () => {
		for (const path of ["/f/unknown", "/f/home-baking/unknown", "/embed/unknown"]) {
			const answer = await forms.fetch(at(path));
			expect(answer.headers.get("X-Frame-Options")).toBe("DENY");
			expect(answer.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
			expect(answer.headers.get("Cache-Control")).toBe("private, no-store");
		}
		const otherPort = await forms.fetch("http://127.0.0.1:4772/f/home-baking");
		expect(otherPort.status).toBe(404);
	});

	it("accepts only declared bounded public context once at Start", async () => {
		const entry = await forms.fetch(at("/api/forms/home-baking/entry"));
		const version = String(((await entry.json()) as { version: string }).version);
		const stored = await forms.fetch(at(`/f/home-baking/stored?v=${version}`));
		expect(stored.status).toBe(200);
		const copy = await stored.text();
		expect(copy).toContain("embedContext");
		expect(copy).toContain("No feedback is dispatched");
		expect((await forms.fetch(at("/f/home-baking/stored?v=not-a-version"))).status).toBe(404);
		const headers = {
			"Content-Type": "application/json",
			Origin: respondent,
			"X-Embed-Version": version,
		};
		const start = (context: unknown, more: Record<string, string> = {}) =>
			forms.fetch(at("/api/forms/home-baking/responses"), {
				method: "POST",
				headers: {
					...headers,
					...(context === undefined ? {} : { "X-Embed-Context": JSON.stringify(context) }),
					...more,
				},
				body: JSON.stringify({ device: "desk", consent: true }),
			});
		for (const value of [
			{ publicRoute: "/recipes?item=7" },
			{ publicRoute: "/recipes#step" },
			{ product: "not-declared" },
			{ product: "x".repeat(65) },
			{ publicRoute: "/recipes", secret: "x" },
		]) {
			expect((await start(value)).status).toBe(400);
		}
		expect((await start({ product: "bread-lab" }, { Origin: owner })).status).toBe(400);
		expect((await start({ product: "bread-lab" }, { "X-Embed-Version": "other" })).status).toBe(
			400,
		);
		const accepted = await start({ product: "bread-lab", publicRoute: "/recipes" });
		expect(accepted.status).toBe(201);
		const { id } = (await accepted.json()) as { id: string };
		const row = await forms.db
			.prepare("SELECT embed_context FROM response WHERE id = ?1")
			.bind(id)
			.first<{ embed_context: string }>();
		expect(JSON.parse(row?.embed_context ?? "null")).toEqual({
			product: "bread-lab",
			publicRoute: "/recipes",
		});
		expect((await start(undefined, { Origin: owner })).status).toBe(400);
		expect((await start(undefined, { "X-Embed-Version": "" })).status).toBe(400);
		const withoutContext = await start(undefined);
		expect(withoutContext.status).toBe(201);
		const withoutContextId = ((await withoutContext.json()) as { id: string }).id;
		expect(
			await forms.db
				.prepare("SELECT embed_context FROM response WHERE id = ?1")
				.bind(withoutContextId)
				.first(),
		).toEqual({ embed_context: null });
	});

	it("keeps closed forms framed for their notice, but refuses Start", async () => {
		const app = await startForms({
			settings: { FORMS_RESPONDENT_ORIGIN: "https://respondent.test" },
		});
		try {
			const cookie = await signUp(app);
			const id = "closed-embed-feedback";
			const definition = {
				...shortFeedback(id),
				embed: { origin: "https://host.test", context: {} },
			};
			expect(
				(
					await app.fetch(
						"/api/owner/forms",
						as(cookie, { method: "POST", body: JSON.stringify({ definition }) }),
					)
				).status,
			).toBe(201);
			for (const state of ["open", "closed"]) {
				expect(
					(
						await app.fetch(
							`/api/owner/forms/${id}/state`,
							as(cookie, { method: "POST", body: JSON.stringify({ state }) }),
						)
					).status,
				).toBe(200);
			}
			const page = await app.fetch(`https://respondent.test/f/${id}`);
			expect(page.status).toBe(200);
			expect(page.headers.get("Content-Security-Policy")).toContain(
				"frame-ancestors https://host.test",
			);
			const start = await app.fetch(`https://respondent.test/api/forms/${id}/responses`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ device: "desk" }),
			});
			expect(start.status).toBe(403);
		} finally {
			await app.dispose();
		}
	});

	it("keeps embedded context out of the optional feedback copy", async () => {
		const app = await startForms({
			origin: owner,
			settings: { FORMS_RESPONDENT_ORIGIN: respondent },
		});
		try {
			const embeddedContext = { product: "bread-lab", publicRoute: "/recipes" };
			const connectorContext = { product: "reviewed-product", route: "/feedback" };
			await app.db
				.prepare(
					`INSERT INTO feedback_connector (
						id, form_id, destination, audience, generation, measure_question_id,
						measure_kind, context_json, version, created_at, updated_at
					) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 1)`,
				)
				.bind(
					"embed-fixture",
					"home-baking",
					"Made-up feedback inbox",
					"the made-up team",
					"fixture-generation",
					"often",
					"choice",
					JSON.stringify(connectorContext),
				)
				.run();

			const entry = await app.fetch(at("/api/forms/home-baking/entry"));
			const { version } = (await entry.json()) as { version: string };
			const disclosures = await app.fetch(at("/api/forms/home-baking/disclosures"));
			expect(disclosures.status).toBe(200);
			expect(await disclosures.json()).toMatchObject({ embed: { origin: owner }, feedback: true });

			const headers = { "Content-Type": "application/json", Origin: respondent };
			const start = await app.fetch(at("/api/forms/home-baking/responses"), {
				method: "POST",
				headers: {
					...headers,
					"X-Embed-Version": version,
					"X-Embed-Context": JSON.stringify(embeddedContext),
				},
				body: JSON.stringify({ device: "desk", consent: true }),
			});
			expect(start.status).toBe(201);
			const { id, secret } = (await start.json()) as { id: string; secret: string };
			const stored = await app.db
				.prepare("SELECT embed_context FROM response WHERE id = ?")
				.bind(id)
				.first<{ embed_context: string }>();
			expect(JSON.parse(stored?.embed_context ?? "null")).toEqual(embeddedContext);
			const post = (action: string, body: unknown) =>
				app.fetch(at(`/api/responses/${id}/${action}`), {
					method: "POST",
					headers: { ...headers, Authorization: `Bearer ${secret}` },
					body: JSON.stringify(body),
				});
			expect(
				(
					await post("progress", {
						answer: { question: "often", value: { option: "weekly" }, activeMs: 500 },
					})
				).status,
			).toBe(200);

			const preview = await post("feedback-preview", { includeNote: false });
			expect(preview.status).toBe(200);
			const prepared = (await preview.json()) as { preview: string; projection: unknown };
			const approvedProjection = { choice: "weekly", ...connectorContext };
			expect(prepared.projection).toEqual(approvedProjection);
			expect((await post("complete", { feedbackPreview: prepared.preview })).status).toBe(200);
			const outbox = await app.db
				.prepare("SELECT payload_json FROM feedback_outbox WHERE response_id = ?")
				.bind(id)
				.all<{ payload_json: string }>();
			expect(outbox.results).toHaveLength(1);
			expect(JSON.parse(outbox.results[0]?.payload_json ?? "{}")).toEqual({
				kind: "feedback",
				generation: "fixture-generation",
				deliveryId: expect.any(String),
				sentAt: expect.any(String),
				...approvedProjection,
			});
		} finally {
			await app.dispose();
		}
	});

	it("rejects a host registration on the respondent origin itself", async () => {
		const app = await startForms({
			settings: { FORMS_RESPONDENT_ORIGIN: "https://respondent.test" },
		});
		try {
			const cookie = await signUp(app);
			const id = "same-origin-embed";
			const definition = {
				...shortFeedback(id),
				embed: { origin: "https://respondent.test", context: {} },
			};
			expect(
				(
					await app.fetch(
						"/api/owner/forms",
						as(cookie, { method: "POST", body: JSON.stringify({ definition }) }),
					)
				).status,
			).toBe(201);
			expect(
				(
					await app.fetch(
						`/api/owner/forms/${id}/state`,
						as(cookie, { method: "POST", body: JSON.stringify({ state: "open" }) }),
					)
				).status,
			).toBe(200);
			expect((await app.fetch(`https://respondent.test/embed/${id}`)).status).toBe(404);
			expect((await app.fetch(`https://respondent.test/f/${id}`)).status).toBe(404);
		} finally {
			await app.dispose();
		}
	});

	it("rejects pending Starts with and without context after the embed is removed", async () => {
		const app = await startForms({
			settings: { FORMS_RESPONDENT_ORIGIN: "https://respondent.test" },
		});
		try {
			const cookie = await signUp(app);
			const id = "embed-version-race";
			const definition = {
				...shortFeedback(id),
				embed: { origin: "https://host.test", context: { product: ["bread-lab"] } },
			};
			expect(
				(
					await app.fetch(
						"/api/owner/forms",
						as(cookie, { method: "POST", body: JSON.stringify({ definition }) }),
					)
				).status,
			).toBe(201);
			expect(
				(
					await app.fetch(
						`/api/owner/forms/${id}/state`,
						as(cookie, { method: "POST", body: JSON.stringify({ state: "open" }) }),
					)
				).status,
			).toBe(200);
			const old = await app.fetch(`/api/forms/${id}/entry`);
			const hash = ((await old.json()) as { version: string }).version;
			const pending = [JSON.stringify({ product: "bread-lab" }), null].map((embedContext, index) =>
				startStatements({
					id: `synthetic-race-${index}`,
					formId: id,
					hash,
					json: JSON.stringify(definition),
					answersVersion: 1,
					seal: "synthetic-seal",
					device: "desk",
					now: Date.now(),
					embedContext,
					embedOrigin: "https://host.test",
					entryMode: "open",
					entrySeal: null,
					entryGeneration: 0,
					entryExpiresAt: null,
				}),
			);
			const changed = await app.fetch(
				`/api/owner/forms/${id}/definition`,
				as(cookie, {
					method: "POST",
					body: JSON.stringify({
						definition: { ...shortFeedback(id), title: "Revised synthetic feedback" },
					}),
				}),
			);
			expect(changed.status).toBe(200);
			for (const statements of pending) {
				const written = await app.db.batch(
					statements.map(({ sql, params }) => app.db.prepare(sql).bind(...params)),
				);
				expect(written.at(-1)?.meta.changes).toBe(0);
			}
			const rows = await app.db
				.prepare("SELECT id FROM response WHERE form_id = ?1")
				.bind(id)
				.all();
			expect(rows.results).toHaveLength(0);
			const after = await app.fetch(`https://respondent.test/api/forms/${id}/responses`, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"X-Embed-Version": hash,
					Origin: "https://respondent.test",
				},
				body: JSON.stringify({ device: "desk" }),
			});
			expect(after.status).toBe(404);
		} finally {
			await app.dispose();
		}
	});

	it("still requires the demo challenge before an embedded Start", async () => {
		const app = await startForms({
			origin: owner,
			settings: { FORMS_RESPONDENT_ORIGIN: respondent, FORMS_DEMO: "1" },
		});
		try {
			const published = await app.fetch(at("/api/forms/home-baking/entry"));
			const { version } = (await published.json()) as { version: string };
			const started = await app.fetch(at("/api/forms/home-baking/responses"), {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"X-Embed-Version": version,
					Origin: respondent,
				},
				body: JSON.stringify({ device: "desk", consent: true }),
			});
			expect(started.status).toBe(503);
			const rows = await app.db.prepare("SELECT id FROM response").all();
			expect(rows.results).toHaveLength(0);
		} finally {
			await app.dispose();
		}
	});

	it("verifies each demo Start against the hostname that served it", async () => {
		const app = await startForms({
			origin: owner,
			settings: {
				FORMS_RESPONDENT_ORIGIN: respondent,
				FORMS_DEMO: "1",
				TURNSTILE_SITE_KEY: "synthetic-key",
				TURNSTILE_SECRET_KEY: "synthetic-secret",
				TURNSTILE_HOSTNAME: "localhost",
			},
		});
		try {
			const published = await app.fetch(at("/api/forms/home-baking/entry"));
			const { version } = (await published.json()) as { version: string };
			const start = (origin: string, turnstile: string) =>
				app.fetch(`${origin}/api/forms/home-baking/responses`, {
					method: "POST",
					headers: {
						"Content-Type": "application/json",
						...(origin === respondent ? { "X-Embed-Version": version, Origin: origin } : {}),
					},
					body: JSON.stringify({ device: "desk", consent: true, turnstile }),
				});
			expect((await start(respondent, "owner-hostname-token")).status).toBe(403);
			expect((await start(owner, "respondent-hostname-token")).status).toBe(403);
			expect((await app.db.prepare("SELECT id FROM response").all()).results).toHaveLength(0);
			expect((await start(respondent, "respondent-hostname-token")).status).toBe(201);
			expect((await start(owner, "owner-hostname-token")).status).toBe(201);
		} finally {
			await app.dispose();
		}
	});

	it("has no embed surface without a distinct respondent origin", async () => {
		const app = await startForms({ origin: owner });
		try {
			expect((await app.fetch("/embed/home-baking")).status).toBe(404);
			const page = await app.fetch("/f/home-baking");
			expect(page.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
		} finally {
			await app.dispose();
		}
	});
});
