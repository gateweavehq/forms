import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDb, runBatch } from "../src/server/db";
import {
	dispatchFeedbackFixture,
	type FeedbackDispatchFixture,
} from "../src/server/feedback-dispatch";
import { deleteFormStatements, withdrawStatements } from "../src/server/statements";
import { type Forms, startForms } from "./forms-worker";

let forms: Forms;
let clock = Date.now();
const origin = "https://track.example.test";
const grant = "fixture-source-grant";
const generation = "fixture-generation";
const reference = "fixture-grant-reference";
const sent: string[] = [];
const issues = new Map<string, boolean>();

async function protectedReceipt(request: Request): Promise<Response> {
	expect(request.url).toBe(`${origin}/api/events`);
	expect(request.method).toBe("POST");
	expect(request.redirect).toBe("manual");
	const body = await request.text();
	sent.push(body);
	if (request.headers.get("Authorization") !== `Bearer ${grant}`) {
		return new Response(null, { status: 404 });
	}
	let raw: unknown;
	try {
		raw = JSON.parse(body);
	} catch {
		return new Response(null, { status: 400 });
	}
	if (!raw || typeof raw !== "object") return new Response(null, { status: 400 });
	const payload = raw as Record<string, unknown>;
	if (
		payload.kind !== "feedback" ||
		payload.generation !== generation ||
		typeof payload.deliveryId !== "string" ||
		payload.choice !== "weekly" ||
		payload.note !== "Synthetic note" ||
		typeof payload.sentAt !== "string"
	)
		return new Response(null, { status: 400 });
	const age = clock - Date.parse(payload.sentAt);
	if (!issues.has(payload.deliveryId) && (age < 0 || age >= 7 * 24 * 60 * 60 * 1000)) {
		return new Response(null, { status: 400 });
	}
	if (!issues.has(payload.deliveryId)) issues.set(payload.deliveryId, true);
	return Response.json({
		state: "open",
		filed: true,
		issue: issues.get(payload.deliveryId)
			? { key: "SYN-1", url: "https://track.example.test/i/SYN-1" }
			: null,
	});
}

beforeAll(async () => {
	forms = await startForms();
});
afterAll(() => forms.dispose());
beforeEach(async () => {
	await forms.db.prepare("DELETE FROM feedback_outbox").run();
	await forms.db.prepare("DELETE FROM feedback_connector").run();
	sent.length = 0;
	issues.clear();
	clock = Date.now();
});

function fixture(transport?: FeedbackDispatchFixture["transport"]): FeedbackDispatchFixture {
	return {
		enabled: true,
		origin,
		grantReference: reference,
		grant,
		generation,
		now: () => clock,
		transport: transport ?? protectedReceipt,
	};
}

async function post(path: string, body: unknown, secret?: string) {
	return forms.fetch(path, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			...(secret ? { Authorization: `Bearer ${secret}` } : {}),
		},
		body: JSON.stringify(body),
	});
}

async function copied() {
	await forms.db.prepare("DELETE FROM feedback_connector").run();
	await forms.db
		.prepare(`INSERT INTO feedback_connector
		(id, form_id, destination, audience, generation, grant_reference, approved_origin, measure_question_id,
		measure_kind, note_question_id, context_json, version, created_at, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1, 1)`)
		.bind(
			"fixture-connector",
			"home-baking",
			"Synthetic Track",
			"Made-up team",
			generation,
			reference,
			origin,
			"often",
			"choice",
			"comments",
			JSON.stringify({ product: "fixture" }),
		)
		.run();
	const started = await post("/api/forms/home-baking/responses", {
		device: "phone",
		consent: true,
	});
	expect(started.status).toBe(201);
	const { id, secret } = (await started.json()) as { id: string; secret: string };
	for (const [question, value] of [
		["often", { option: "weekly" }],
		["comments", "Synthetic note"],
	] as const) {
		expect(
			(
				await post(
					`/api/responses/${id}/progress`,
					{
						answer: { question, value, activeMs: 500 },
					},
					secret,
				)
			).status,
		).toBe(200);
	}
	const preview = await post(
		`/api/responses/${id}/feedback-preview`,
		{ includeNote: true },
		secret,
	);
	expect(preview.status).toBe(200);
	const shown = (await preview.json()) as { preview: string };
	expect(
		(await post(`/api/responses/${id}/complete`, { feedbackPreview: shown.preview }, secret))
			.status,
	).toBe(200);
	const row = await forms.db
		.prepare("SELECT * FROM feedback_outbox WHERE response_id = ?")
		.bind(id)
		.first<{
			payload_json: string;
			sent_at: number;
			delivery_id: string;
			id: string;
			grant_reference: string | null;
			approved_origin: string | null;
		}>();
	if (!row) throw new Error("missing frozen copy");
	clock = row.sent_at;
	return { id, secret, row };
}

async function state(id: string) {
	return forms.db
		.prepare(
			"SELECT state, attempts, result_code, payload_json, claim_id FROM feedback_outbox WHERE id = ?",
		)
		.bind(id)
		.first<{
			state: string;
			attempts: number;
			result_code: string | null;
			payload_json: string;
			claim_id: string | null;
		}>();
}

async function withdraw(id: string) {
	const row = await forms.db
		.prepare("SELECT definition_hash FROM response WHERE id = ?")
		.bind(id)
		.first<{ definition_hash: string }>();
	return runBatch(
		createDb(forms.db),
		withdrawStatements({
			responseId: id,
			definitionHash: row?.definition_hash ?? "",
			afterCompletion: true,
		}),
	);
}

describe("fixture-only frozen feedback dispatch", () => {
	it("sends exact frozen bytes once and records one accepted result", async () => {
		const { row } = await copied();
		const envelope = JSON.parse(row.payload_json) as Record<string, unknown>;
		expect(envelope).toMatchObject({
			kind: "feedback",
			generation,
			deliveryId: row.delivery_id,
			sentAt: new Date(row.sent_at).toISOString(),
			choice: "weekly",
			note: "Synthetic note",
		});
		expect(row).toMatchObject({ grant_reference: reference, approved_origin: origin });
		expect(await dispatchFeedbackFixture(createDb(forms.db), fixture())).toMatchObject({
			accepted: 1,
		});
		expect(sent).toEqual([row.payload_json]);
		expect(issues.size).toBe(1);
		expect(await state(row.id)).toMatchObject({
			state: "accepted",
			attempts: 1,
			result_code: "accepted",
		});
		expect((await dispatchFeedbackFixture(createDb(forms.db), fixture())).claimed).toBe(0);
		expect(sent).toHaveLength(1);
	});

	it("never contacts transport while disabled, empty, or pointed at a different origin", async () => {
		const config = fixture();
		expect((await dispatchFeedbackFixture(createDb(forms.db), config)).claimed).toBe(0);
		const { row } = await copied();
		config.enabled = false;
		expect((await dispatchFeedbackFixture(createDb(forms.db), config)).claimed).toBe(0);
		config.enabled = true;
		config.origin = "https://track.example.test/changed";
		expect((await dispatchFeedbackFixture(createDb(forms.db), config)).claimed).toBe(0);
		expect(await state(row.id)).toMatchObject({ state: "pending" });
		config.origin = "https://other.example.test";
		expect((await dispatchFeedbackFixture(createDb(forms.db), config)).claimed).toBe(0);
		expect(await state(row.id)).toMatchObject({ state: "ended", result_code: "authority-changed" });
		expect(sent).toHaveLength(0);
	});

	it("withdrawal before claim removes the copy and prevents a send", async () => {
		const { id, row } = await copied();
		expect((await withdraw(id)).at(-1)).toBe(1);
		expect(await state(row.id)).toBeNull();
		expect((await dispatchFeedbackFixture(createDb(forms.db), fixture())).claimed).toBe(0);
		expect(sent).toHaveLength(0);
	});

	it("withdrawal between candidate read and claim wins", async () => {
		const { id, row } = await copied();
		const config = fixture();
		config.beforeClaim = async () => {
			expect((await withdraw(id)).at(-1)).toBe(1);
		};
		expect((await dispatchFeedbackFixture(createDb(forms.db), config)).claimed).toBe(0);
		expect(await state(row.id)).toBeNull();
		expect(sent).toHaveLength(0);
	});

	it("withdrawal after claim removes the projection and fences the late receipt", async () => {
		const { id, row } = await copied();
		let release: (() => void) | undefined;
		let entered: (() => void) | undefined;
		const waiting = new Promise<void>((resolve) => {
			entered = resolve;
		});
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		const config = fixture(async (request) => {
			sent.push(await request.text());
			entered?.();
			await held;
			return Response.json({
				state: "open",
				filed: true,
				issue: { key: "SYN-1", url: "https://track.example.test/i/SYN-1" },
			});
		});
		const running = dispatchFeedbackFixture(createDb(forms.db), config);
		await waiting;
		expect((await withdraw(id)).at(-1)).toBe(1);
		release?.();
		expect((await running).accepted).toBe(0);
		expect(await state(row.id)).toBeNull();
		clock += 31_000;
		expect((await dispatchFeedbackFixture(createDb(forms.db), fixture())).claimed).toBe(0);
		expect(sent).toHaveLength(1);
	});

	it("two workers claim one row, even while the first send waits", async () => {
		const { row } = await copied();
		let release: (() => void) | undefined;
		let entered: (() => void) | undefined;
		const waiting = new Promise<void>((resolve) => {
			entered = resolve;
		});
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		const config = fixture(async (request) => {
			sent.push(await request.text());
			entered?.();
			await held;
			return Response.json({
				state: "open",
				filed: true,
				issue: { key: "SYN-1", url: "https://track.example.test/i/SYN-1" },
			});
		});
		const first = dispatchFeedbackFixture(createDb(forms.db), config);
		await waiting;
		const second = await dispatchFeedbackFixture(createDb(forms.db), config);
		release?.();
		expect(second.claimed).toBe(0);
		expect((await first).accepted).toBe(1);
		expect(sent).toEqual([row.payload_json]);
	});

	it("the conditional D1 claim lets only one worker win after both read pending", async () => {
		const { row } = await copied();
		let arrivals = 0;
		let release: (() => void) | undefined;
		const both = new Promise<void>((resolve) => {
			release = resolve;
		});
		const config = fixture();
		config.beforeClaim = async () => {
			arrivals++;
			if (arrivals === 2) release?.();
			await both;
		};
		const results = await Promise.all([
			dispatchFeedbackFixture(createDb(forms.db), config),
			dispatchFeedbackFixture(createDb(forms.db), config),
		]);
		expect(results.reduce((n, result) => n + result.claimed, 0)).toBe(1);
		expect(results.reduce((n, result) => n + result.accepted, 0)).toBe(1);
		expect(sent).toEqual([row.payload_json]);
	});

	it("a lost reply after receiver commit retries frozen bytes through two competing workers", async () => {
		const { row } = await copied();
		let first = true;
		const config = fixture(async (request) => {
			const receipt = await protectedReceipt(request);
			if (first) {
				first = false;
				throw new Error("synthetic lost reply");
			}
			return receipt;
		});
		expect((await dispatchFeedbackFixture(createDb(forms.db), config)).retried).toBe(1);
		clock += 1000;
		const outcomes = await Promise.all([
			dispatchFeedbackFixture(createDb(forms.db), config),
			dispatchFeedbackFixture(createDb(forms.db), config),
		]);
		expect(outcomes.reduce((n, result) => n + result.accepted, 0)).toBe(1);
		expect(sent).toEqual([row.payload_json, row.payload_json]);
		expect(issues.size).toBe(1);
		expect(await state(row.id)).toMatchObject({ state: "accepted", attempts: 2 });
	});

	it("an expired claim transfers only with attempts and window left; stale finalization loses", async () => {
		const { row } = await copied();
		await forms.db
			.prepare(
				"UPDATE feedback_outbox SET state = 'claimed', claim_id = 'old', lease_until = ?, attempts = 1 WHERE id = ?",
			)
			.bind(clock - 1, row.id)
			.run();
		expect((await dispatchFeedbackFixture(createDb(forms.db), fixture())).accepted).toBe(1);
		expect(await state(row.id)).toMatchObject({ state: "accepted", attempts: 2 });
		const { finishFeedbackStatement } = await import("../src/server/statements");
		expect(
			(
				await runBatch(createDb(forms.db), [
					finishFeedbackStatement({
						id: row.id,
						claimId: "old",
						state: "pending",
						code: "transport-failure",
						nextAttemptAt: clock,
						now: clock,
					}),
				])
			)[0],
		).toBe(0);
		expect(await state(row.id)).toMatchObject({ state: "accepted" });
	});

	it.each([
		["attempts", 3, 0, "attempts-exhausted"],
		["window", 1, 7 * 24 * 60 * 60 * 1000, "window-expired"],
	])("ends an expired claim without retry eligibility: %s", async (_name, attempts, age, code) => {
		const { row } = await copied();
		clock += Number(age);
		await forms.db
			.prepare(
				"UPDATE feedback_outbox SET state = 'claimed', claim_id = 'old', lease_until = ?, attempts = ? WHERE id = ?",
			)
			.bind(clock - 1, attempts, row.id)
			.run();
		expect((await dispatchFeedbackFixture(createDb(forms.db), fixture())).ended).toBe(1);
		expect(await state(row.id)).toMatchObject({
			state: "ended",
			result_code: code,
			payload_json: "",
		});
		expect(sent).toHaveLength(0);
	});

	it("accepts a null issue receipt after receiver deletion", async () => {
		const { row } = await copied();
		issues.set(row.delivery_id, false);
		expect((await dispatchFeedbackFixture(createDb(forms.db), fixture())).accepted).toBe(1);
		expect(await state(row.id)).toMatchObject({ state: "accepted" });
		expect(sent).toHaveLength(1);
		expect(issues.size).toBe(1);
		expect(issues.get(row.delivery_id)).toBe(false);
	});

	it("the protected fixture refuses a wrong source grant with 404", async () => {
		const { row } = await copied();
		const config = fixture();
		config.grant = "different-synthetic-grant";
		expect((await dispatchFeedbackFixture(createDb(forms.db), config)).ended).toBe(1);
		expect(await state(row.id)).toMatchObject({ state: "ended", result_code: "grant-refused" });
		expect(issues.size).toBe(0);
	});

	it("the protected fixture refuses a mismatched projection with 400", async () => {
		const { row } = await copied();
		const damaged = JSON.parse(row.payload_json) as Record<string, unknown>;
		damaged.choice = "different";
		await forms.db
			.prepare("UPDATE feedback_outbox SET payload_json = ? WHERE id = ?")
			.bind(JSON.stringify(damaged), row.id)
			.run();
		expect((await dispatchFeedbackFixture(createDb(forms.db), fixture())).ended).toBe(1);
		expect(await state(row.id)).toMatchObject({
			state: "ended",
			result_code: "projection-refused",
		});
		expect(issues.size).toBe(0);
	});

	it.each([
		[
			"extra-receipt-field",
			() => Response.json({ state: "open", filed: true, issue: null, raw: "synthetic" }),
			"receipt-invalid",
			"pending",
		],
		[
			"old-string-issue",
			() => Response.json({ state: "open", filed: true, issue: "SYN-1" }),
			"receipt-invalid",
			"pending",
		],
		[
			"missing-issue-url",
			() => Response.json({ state: "open", filed: true, issue: { key: "SYN-1" } }),
			"receipt-invalid",
			"pending",
		],
		[
			"wrong-issue-shape",
			() =>
				Response.json({
					state: "open",
					filed: true,
					issue: { key: 1, url: "https://track.example.test/i/1" },
				}),
			"receipt-invalid",
			"pending",
		],
		[
			"false-success",
			() => Response.json({ state: "open", filed: false, issue: null }),
			"receipt-invalid",
			"pending",
		],
		[
			"malformed",
			() => Response.json({ state: "open", filed: true }),
			"receipt-invalid",
			"pending",
		],
		["wrong-grant", () => new Response(null, { status: 404 }), "grant-refused", "ended"],
		["projection", () => new Response(null, { status: 400 }), "projection-refused", "ended"],
		[
			"redirect",
			() => Response.redirect("https://other.example.test/api/events"),
			"redirect",
			"ended",
		],
	])("handles %s without treating it as accepted", async (_name, response, code, expected) => {
		const { row } = await copied();
		const config = fixture(async (request) => {
			sent.push(await request.text());
			return response();
		});
		await dispatchFeedbackFixture(createDb(forms.db), config);
		expect(await state(row.id)).toMatchObject({ state: expected, result_code: code });
		expect(sent).toHaveLength(1);
	});

	it("bounds 429 Retry-After, transport failures and exhausted attempts", async () => {
		const { row } = await copied();
		let calls = 0;
		const config = fixture(async (request) => {
			sent.push(await request.text());
			calls++;
			if (calls === 1) return new Response(null, { status: 429, headers: { "Retry-After": "2" } });
			throw new Error("synthetic transport failure");
		});
		expect((await dispatchFeedbackFixture(createDb(forms.db), config)).retried).toBe(1);
		clock += 1999;
		expect((await dispatchFeedbackFixture(createDb(forms.db), config)).claimed).toBe(0);
		clock++;
		expect((await dispatchFeedbackFixture(createDb(forms.db), config)).retried).toBe(1);
		clock += 2000;
		expect((await dispatchFeedbackFixture(createDb(forms.db), config)).ended).toBe(1);
		expect(await state(row.id)).toMatchObject({
			state: "ended",
			attempts: 3,
			result_code: "attempts-exhausted",
		});
		clock += 60_000;
		expect((await dispatchFeedbackFixture(createDb(forms.db), config)).claimed).toBe(0);
		expect(sent).toHaveLength(3);
	});

	it("a zero Retry-After still waits for the minimum backoff", async () => {
		await copied();
		const config = fixture(async (request) => {
			sent.push(await request.text());
			return new Response(null, { status: 429, headers: { "Retry-After": "0" } });
		});
		expect((await dispatchFeedbackFixture(createDb(forms.db), config)).retried).toBe(1);
		clock += 999;
		expect((await dispatchFeedbackFixture(createDb(forms.db), config)).claimed).toBe(0);
		clock++;
		expect((await dispatchFeedbackFixture(createDb(forms.db), config)).retried).toBe(1);
		expect(sent).toHaveLength(2);
	});

	it("changed grant reference or generation cannot claim", async () => {
		const { row } = await copied();
		await forms.db
			.prepare("UPDATE feedback_connector SET grant_reference = ?")
			.bind("rotated-reference")
			.run();
		expect((await dispatchFeedbackFixture(createDb(forms.db), fixture())).ended).toBe(1);
		expect(await state(row.id)).toMatchObject({ state: "ended", result_code: "authority-changed" });
		expect(sent).toHaveLength(0);
	});

	it("a same-generation replacement with matching new fixture authority cannot send old bytes", async () => {
		const { row } = await copied();
		const nextOrigin = "https://replacement.example.test";
		const nextReference = "replacement-reference";
		await forms.db
			.prepare("UPDATE feedback_connector SET grant_reference = ?, approved_origin = ?")
			.bind(nextReference, nextOrigin)
			.run();
		const config = fixture();
		config.origin = nextOrigin;
		config.grantReference = nextReference;
		expect((await dispatchFeedbackFixture(createDb(forms.db), config)).ended).toBe(1);
		expect(await state(row.id)).toMatchObject({ state: "ended", result_code: "authority-changed" });
		expect(sent).toHaveLength(0);
	});

	it("D1 refuses a same-generation authority change after the candidate read", async () => {
		const { row } = await copied();
		const config = fixture();
		config.beforeClaim = async () => {
			await forms.db
				.prepare("UPDATE feedback_connector SET grant_reference = ?, approved_origin = ?")
				.bind("replacement-reference", "https://replacement.example.test")
				.run();
		};
		expect((await dispatchFeedbackFixture(createDb(forms.db), config)).claimed).toBe(0);
		expect(await state(row.id)).toMatchObject({ state: "pending", attempts: 0 });
		expect(sent).toHaveLength(0);
	});

	it.each(["grant_reference", "approved_origin"])(
		"a %s change after claim prevents transport",
		async (column) => {
			const { row } = await copied();
			const config = fixture();
			config.beforeSend = async () => {
				await forms.db
					.prepare(`UPDATE feedback_connector SET ${column} = ?`)
					.bind(
						column === "approved_origin"
							? "https://replacement.example.test"
							: "replacement-reference",
					)
					.run();
			};
			expect((await dispatchFeedbackFixture(createDb(forms.db), config)).ended).toBe(1);
			expect(await state(row.id)).toMatchObject({
				state: "ended",
				result_code: "authority-changed",
			});
			expect(sent).toHaveLength(0);
		},
	);

	it("a legacy row without frozen authority has no send authority", async () => {
		const { row } = await copied();
		await forms.db
			.prepare(
				"UPDATE feedback_outbox SET grant_reference = NULL, approved_origin = NULL WHERE id = ?",
			)
			.bind(row.id)
			.run();
		expect((await dispatchFeedbackFixture(createDb(forms.db), fixture())).ended).toBe(1);
		expect(sent).toHaveLength(0);
	});

	it("an outbox row without a completed response cannot claim", async () => {
		const { id, row } = await copied();
		await forms.db.prepare("UPDATE response SET completed_at = NULL WHERE id = ?").bind(id).run();
		expect((await dispatchFeedbackFixture(createDb(forms.db), fixture())).ended).toBe(1);
		expect(await state(row.id)).toMatchObject({ state: "ended", result_code: "authority-changed" });
		expect(sent).toHaveLength(0);
	});

	it("a grant rotation after claim ends without sending", async () => {
		const { row } = await copied();
		const config = fixture();
		config.beforeSend = async () => {
			await forms.db
				.prepare("UPDATE feedback_connector SET generation = ?")
				.bind("rotated-generation")
				.run();
		};
		expect((await dispatchFeedbackFixture(createDb(forms.db), config)).ended).toBe(1);
		expect(await state(row.id)).toMatchObject({
			state: "ended",
			result_code: "authority-changed",
			payload_json: "",
		});
		expect(sent).toHaveLength(0);
	});

	it("Retry-After past the first-send window ends the row", async () => {
		const { row } = await copied();
		const config = fixture(async (request) => {
			sent.push(await request.text());
			return new Response(null, { status: 429, headers: { "Retry-After": "604800" } });
		});
		expect((await dispatchFeedbackFixture(createDb(forms.db), config)).ended).toBe(1);
		expect(await state(row.id)).toMatchObject({
			state: "ended",
			result_code: "window-expired",
		});
		expect(sent).toHaveLength(1);
	});

	it("a 503 Retry-After waits sixty seconds then recovers with the same bytes", async () => {
		const { row } = await copied();
		let calls = 0;
		const config = fixture(async (request) => {
			sent.push(await request.text());
			calls++;
			return calls === 1
				? new Response(null, { status: 503, headers: { "Retry-After": "60" } })
				: Response.json({ state: "open", filed: true, issue: null });
		});
		expect((await dispatchFeedbackFixture(createDb(forms.db), config)).retried).toBe(1);
		clock += 59_999;
		expect((await dispatchFeedbackFixture(createDb(forms.db), config)).claimed).toBe(0);
		clock++;
		expect((await dispatchFeedbackFixture(createDb(forms.db), config)).accepted).toBe(1);
		expect(sent).toEqual([row.payload_json, row.payload_json]);
	});

	it("a 503 delay beyond seven days ends with no later send", async () => {
		const { row } = await copied();
		const config = fixture(async (request) => {
			sent.push(await request.text());
			return new Response(null, { status: 503, headers: { "Retry-After": "604800" } });
		});
		expect((await dispatchFeedbackFixture(createDb(forms.db), config)).ended).toBe(1);
		clock += 604_800_000;
		expect((await dispatchFeedbackFixture(createDb(forms.db), config)).claimed).toBe(0);
		expect(await state(row.id)).toMatchObject({ state: "ended", result_code: "window-expired" });
		expect(sent).toEqual([row.payload_json]);
	});

	it("a claim reaching the seven-day boundary before transport never sends", async () => {
		const { row } = await copied();
		const config = fixture();
		config.beforeSend = async () => {
			clock = row.sent_at + 7 * 24 * 60 * 60 * 1000;
		};
		expect((await dispatchFeedbackFixture(createDb(forms.db), config)).claimed).toBe(1);
		expect(sent).toHaveLength(0);
		clock += 31_000;
		expect((await dispatchFeedbackFixture(createDb(forms.db), fixture())).ended).toBe(1);
		expect(await state(row.id)).toMatchObject({ state: "ended", result_code: "window-expired" });
	});

	it("a body returned after the lease cannot finalize, then the same bytes recover", async () => {
		const { row } = await copied();
		let release: (() => void) | undefined;
		let parsing: (() => void) | undefined;
		const started = new Promise<void>((resolve) => {
			parsing = resolve;
		});
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		const delayed = fixture(async (request) => {
			sent.push(await request.text());
			return new Response(
				new ReadableStream({
					async pull(controller) {
						parsing?.();
						await held;
						controller.enqueue(
							new TextEncoder().encode(JSON.stringify({ state: "open", filed: true, issue: null })),
						);
						controller.close();
					},
				}),
				{ headers: { "Content-Type": "application/json" } },
			);
		});
		const running = dispatchFeedbackFixture(createDb(forms.db), delayed);
		await started;
		clock += 30_001;
		release?.();
		expect((await running).accepted).toBe(0);
		expect(await state(row.id)).toMatchObject({ state: "claimed", attempts: 1 });
		expect((await dispatchFeedbackFixture(createDb(forms.db), fixture())).accepted).toBe(1);
		expect(sent).toEqual([row.payload_json, row.payload_json]);
	});

	it("an uncooperative transport returns within a short lease without a late write", async () => {
		const { row } = await copied();
		let rejectTransport: ((reason?: unknown) => void) | undefined;
		const never = new Promise<Response>((_resolve, reject) => {
			rejectTransport = reject;
		});
		const config = fixture(() => never);
		config.leaseMs = 20;
		const began = performance.now();
		expect((await dispatchFeedbackFixture(createDb(forms.db), config)).retried).toBe(1);
		expect(performance.now() - began).toBeLessThan(1000);
		const before = await state(row.id);
		rejectTransport?.(new Error("late synthetic transport rejection"));
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(await state(row.id)).toEqual(before);
		expect(sent).toHaveLength(0);
	});

	it("an uncooperative response body cannot hold the dispatcher or write late", async () => {
		const { row } = await copied();
		let release: (() => void) | undefined;
		const held = new Promise<void>((resolve) => {
			release = resolve;
		});
		const config = fixture(async (request) => {
			sent.push(await request.text());
			return new Response(
				new ReadableStream({
					async pull(controller) {
						await held;
						controller.enqueue(
							new TextEncoder().encode('{"state":"open","filed":true,"issue":null}'),
						);
						controller.close();
					},
				}),
			);
		});
		config.leaseMs = 20;
		const began = performance.now();
		expect((await dispatchFeedbackFixture(createDb(forms.db), config)).retried).toBe(1);
		expect(performance.now() - began).toBeLessThan(1000);
		const before = await state(row.id);
		release?.();
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(await state(row.id)).toEqual(before);
		expect(sent).toEqual([row.payload_json]);
	});

	it("owner form deletion wins after a candidate read but before claim", async () => {
		const { id, row } = await copied();
		const response = await forms.db
			.prepare("SELECT definition_hash FROM response WHERE id = ?")
			.bind(id)
			.first<{ definition_hash: string }>();
		await forms.db
			.prepare("INSERT INTO user (id, name, email, email_verified) VALUES (?, ?, ?, 1)")
			.bind("fixture-owner", "Made-up owner", "owner@example.test")
			.run();
		await forms.db
			.prepare(`INSERT INTO form
			(id, owner_id, title, state, definition_hash, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, 1, 1)`)
			.bind("home-baking", "fixture-owner", "Made-up form", "open", response?.definition_hash)
			.run();
		const config = fixture();
		config.beforeClaim = async () => {
			const changed = await runBatch(
				createDb(forms.db),
				deleteFormStatements({
					id: "home-baking",
					ownerId: "fixture-owner",
				}),
			);
			expect(changed).toContain(1);
		};
		expect((await dispatchFeedbackFixture(createDb(forms.db), config)).claimed).toBe(0);
		expect(await state(row.id)).toBeNull();
		expect((await dispatchFeedbackFixture(createDb(forms.db), fixture())).claimed).toBe(0);
	});
});
