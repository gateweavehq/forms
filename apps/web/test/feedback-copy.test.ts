import { readFileSync } from "node:fs";
import { parseDefinition } from "@gateweave/forms-schema";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDb, runBatch } from "../src/server/db";
import { response } from "../src/server/db/schema";
import { completionCopy } from "../src/server/feedback";
import { completeResponse } from "../src/server/responses";
import {
	completeStatements,
	feedbackPreviewStatement,
	withdrawStatements,
} from "../src/server/statements";
import { type Forms, startForms } from "./forms-worker";

let forms: Forms;

beforeAll(async () => {
	forms = await startForms();
});
afterAll(() => forms.dispose());

interface Started {
	id: string;
	secret: string;
}

const json = { "Content-Type": "application/json" };
const bearer = ({ secret }: Started) => ({ Authorization: `Bearer ${secret}` });

function post(path: string, body: unknown, started?: Started) {
	return forms.fetch(path, {
		method: "POST",
		headers: { ...json, ...(started ? bearer(started) : {}) },
		body: JSON.stringify(body),
	});
}

async function start(): Promise<Started> {
	const response = await post("/api/forms/home-baking/responses", {
		device: "phone",
		consent: true,
	});
	expect(response.status).toBe(201);
	return (await response.json()) as Started;
}

async function save(started: Started, question: string, value: unknown) {
	const saved = await post(
		`/api/responses/${started.id}/progress`,
		{ answer: { question, value, activeMs: 500 } },
		started,
	);
	expect(saved.status).toBe(200);
}

const complete = (started: Started, body: Record<string, unknown> = {}) =>
	post(`/api/responses/${started.id}/complete`, body, started);

const preview = (started: Started, includeNote = true) =>
	post(`/api/responses/${started.id}/feedback-preview`, { includeNote }, started);

async function count(table: string, column: string, id: string): Promise<number> {
	const row = await forms.db
		.prepare(`SELECT count(*) AS n FROM ${table} WHERE ${column} = ?`)
		.bind(id)
		.first<{ n: number }>();
	return row?.n ?? -1;
}

async function seedConnector(version = 1) {
	await forms.db.prepare("DELETE FROM feedback_connector").run();
	await forms.db
		.prepare(
			`INSERT INTO feedback_connector
			(id, form_id, destination, audience, generation, grant_reference, approved_origin,
			measure_question_id, measure_kind,
			note_question_id, context_json, version, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 1)`,
		)
		.bind(
			"fixture-connector",
			"home-baking",
			"Track / Made-up product feedback",
			"the made-up product team",
			"fixture-generation",
			"fixture-grant-reference",
			"https://track.example.test",
			"often",
			"choice",
			"comments",
			JSON.stringify({ product: "forms", version: "fixture", route: "form", plan: "test" }),
			version,
		)
		.run();
}

async function answerFeedback(started: Started, note = "The cards made this easy.") {
	await save(started, "often", { option: "weekly" });
	await save(started, "comments", note);
}

beforeEach(() => forms.db.prepare("DELETE FROM feedback_connector").run());

describe("a server-held feedback copy", () => {
	it("is unavailable without a connector and ordinary completion stays unchanged", async () => {
		const started = await start();
		await answerFeedback(started);
		expect((await preview(started)).status).toBe(404);
		expect((await complete(started)).status).toBe(200);
		expect(await count("feedback_outbox", "response_id", started.id)).toBe(0);
	});

	it("writes no copy when completion does not choose one", async () => {
		await seedConnector();
		const started = await start();
		await answerFeedback(started);
		const prepared = await preview(started);
		expect(prepared.status).toBe(200);
		expect((await complete(started)).status).toBe(200);
		expect(await count("feedback_outbox", "response_id", started.id)).toBe(0);
		expect(await count("feedback_preview", "response_id", started.id)).toBe(0);
	});

	it("accepts an authenticated bodyless completion as the explicit no-copy path", async () => {
		await seedConnector();
		const started = await start();
		await answerFeedback(started);
		const strict = await complete(started, { feedbackPreview: 1 });
		expect(strict.status).toBe(400);
		const done = await forms.fetch(`/api/responses/${started.id}/complete`, {
			method: "POST",
			headers: bearer(started),
		});
		expect(done.status).toBe(200);
		expect(await count("feedback_outbox", "response_id", started.id)).toBe(0);
	});

	it("freezes exactly the prepared projection with the completion, once across a retry", async () => {
		await seedConnector();
		const started = await start();
		await answerFeedback(started);
		const prepared = await preview(started);
		expect(prepared.status).toBe(200);
		const shown = (await prepared.json()) as {
			preview: string;
			destination: string;
			audience: string;
			projection: Record<string, unknown>;
		};
		expect(shown.destination).toBe("Track / Made-up product feedback");
		expect(shown.audience).toBe("the made-up product team");
		expect(shown.projection).toEqual({
			choice: "weekly",
			note: "The cards made this easy.",
			product: "forms",
			version: "fixture",
			route: "form",
			plan: "test",
		});
		expect(JSON.stringify(shown)).not.toContain("fixture-generation");

		const done = await complete(started, { feedbackPreview: shown.preview });
		expect(done.status).toBe(200);
		expect(await count("feedback_outbox", "response_id", started.id)).toBe(1);
		const row = await forms.db
			.prepare(
				"SELECT payload_json, sent_at, delivery_id, grant_reference, approved_origin FROM feedback_outbox WHERE response_id = ?",
			)
			.bind(started.id)
			.first<{
				payload_json: string;
				sent_at: number;
				delivery_id: string;
				grant_reference: string;
				approved_origin: string;
			}>();
		expect(row).toMatchObject({
			grant_reference: "fixture-grant-reference",
			approved_origin: "https://track.example.test",
		});
		const payload = JSON.parse(row?.payload_json ?? "{}") as Record<string, unknown>;
		const { kind, generation, deliveryId, sentAt, ...projection } = payload;
		expect(kind).toBe("feedback");
		expect(generation).toBe("fixture-generation");
		expect(deliveryId).toBe(row?.delivery_id);
		expect(new Date(row?.sent_at ?? 0).toISOString()).toBe(sentAt);
		expect(projection).toEqual(shown.projection);
		for (const forbidden of ["responseId", "secret", "position", "activeMs", "email"]) {
			expect(payload).not.toHaveProperty(forbidden);
		}
		expect(await count("feedback_preview", "response_id", started.id)).toBe(0);

		const before = row?.payload_json;
		expect((await complete(started, { feedbackPreview: shown.preview })).status).toBe(200);
		expect(await count("feedback_outbox", "response_id", started.id)).toBe(1);
		expect(
			await forms.db
				.prepare("SELECT payload_json FROM feedback_outbox WHERE response_id = ?")
				.bind(started.id)
				.first("payload_json"),
		).toBe(before);
	});

	it("is unavailable when connector configuration cannot produce a valid payload", async () => {
		await seedConnector();
		await forms.db.prepare("UPDATE feedback_connector SET context_json = 'not-json'").run();
		const badContext = await start();
		await answerFeedback(badContext);
		expect((await preview(badContext)).status).toBe(409);

		await forms.db
			.prepare("UPDATE feedback_connector SET context_json = ?, measure_kind = 'other'")
			.bind(JSON.stringify({ product: "forms", route: "form" }))
			.run();
		const badKind = await start();
		await answerFeedback(badKind);
		expect((await preview(badKind)).status).toBe(409);
	});

	it("refuses a note Track could not store unchanged", async () => {
		await seedConnector();
		const started = await start();
		await answerFeedback(started, "broken\0text");
		const prepared = await preview(started);
		expect(prepared.status).toBe(422);
		expect(await prepared.json()).toMatchObject({ feedback: "note-malformed" });
		expect(await count("feedback_preview", "response_id", started.id)).toBe(0);
	});

	it("omits the note when it was not selected", async () => {
		await seedConnector();
		const started = await start();
		await answerFeedback(started);
		const prepared = await preview(started, false);
		expect(prepared.status).toBe(200);
		const shown = (await prepared.json()) as {
			preview: string;
			includeNote: boolean;
			projection: Record<string, unknown>;
		};
		expect(shown.includeNote).toBe(false);
		expect(shown.projection).not.toHaveProperty("note");
		expect((await complete(started, { feedbackPreview: shown.preview })).status).toBe(200);
		const payload = await forms.db
			.prepare("SELECT payload_json FROM feedback_outbox WHERE response_id = ?")
			.bind(started.id)
			.first<{ payload_json: string }>();
		expect(JSON.parse(payload?.payload_json ?? "{}")).not.toHaveProperty("note");
	});

	it("never projects a detached answer", async () => {
		await seedConnector();
		const detachedMeasure = await start();
		await answerFeedback(detachedMeasure);
		await forms.db.prepare("UPDATE feedback_connector SET measure_question_id = 'contact'").run();
		expect((await preview(detachedMeasure)).status).toBe(409);

		await forms.db
			.prepare(
				"UPDATE feedback_connector SET measure_question_id = 'often', note_question_id = 'email'",
			)
			.run();
		expect((await preview(detachedMeasure)).status).toBe(409);
		expect(await count("feedback_preview", "response_id", detachedMeasure.id)).toBe(0);
	});

	it("keeps only the latest preview for a response", async () => {
		await seedConnector();
		const started = await start();
		await answerFeedback(started);
		const first = (await (await preview(started)).json()) as { preview: string };
		const second = (await (await preview(started)).json()) as { preview: string };
		expect(second.preview).not.toBe(first.preview);
		expect(await count("feedback_preview", "response_id", started.id)).toBe(1);
		expect((await complete(started, { feedbackPreview: first.preview })).status).toBe(409);
		expect((await complete(started, { feedbackPreview: second.preview })).status).toBe(200);
		expect(await count("feedback_outbox", "response_id", started.id)).toBe(1);
	});

	it("writes no preview when an answer save wins first", async () => {
		await seedConnector();
		const started = await start();
		await answerFeedback(started);
		const before = await forms.db
			.prepare("SELECT definition_hash, answer_revision FROM response WHERE id = ?")
			.bind(started.id)
			.first<{ definition_hash: string; answer_revision: number }>();
		await save(started, "often", { option: "monthly" });

		const written = await runBatch(
			createDb(forms.db),
			feedbackPreviewStatement({
				id: "losing-preview",
				responseId: started.id,
				formId: "home-baking",
				connectorId: "fixture-connector",
				connectorVersion: 1,
				connectorGeneration: "fixture-generation",
				grantReference: "fixture-grant-reference",
				approvedOrigin: "https://track.example.test",
				definitionHash: before?.definition_hash ?? "",
				answerRevision: before?.answer_revision ?? -1,
				includeNote: true,
				projection: "{}",
				now: Date.now(),
			}),
		);
		expect(written).toEqual([0, 0]);
		expect(await count("feedback_preview", "response_id", started.id)).toBe(0);
	});

	it("does not write or replace a preview when authority changes before its transaction", async () => {
		await seedConnector();
		const started = await start();
		await answerFeedback(started);
		const first = (await (await preview(started)).json()) as { preview: string };
		const before = await forms.db
			.prepare("SELECT definition_hash, answer_revision FROM response WHERE id = ?")
			.bind(started.id)
			.first<{ definition_hash: string; answer_revision: number }>();
		await forms.db
			.prepare("UPDATE feedback_connector SET grant_reference = ?, approved_origin = ?")
			.bind("replacement-reference", "https://replacement.example.test")
			.run();

		const written = await runBatch(
			createDb(forms.db),
			feedbackPreviewStatement({
				id: "losing-preview",
				responseId: started.id,
				formId: "home-baking",
				connectorId: "fixture-connector",
				connectorVersion: 1,
				connectorGeneration: "fixture-generation",
				grantReference: "fixture-grant-reference",
				approvedOrigin: "https://track.example.test",
				definitionHash: before?.definition_hash ?? "",
				answerRevision: before?.answer_revision ?? -1,
				includeNote: true,
				projection: "{}",
				now: Date.now(),
			}),
		);
		expect(written).toEqual([0, 0]);
		expect(await count("feedback_preview", "response_id", started.id)).toBe(1);
		expect(await count("feedback_preview", "id", first.preview)).toBe(1);
		expect((await complete(started, { feedbackPreview: "losing-preview" })).status).toBe(409);
		expect(await count("feedback_outbox", "response_id", started.id)).toBe(0);

		const fresh = await preview(started);
		expect(fresh.status).toBe(200);
		const shown = (await fresh.json()) as { preview: string };
		expect((await complete(started, { feedbackPreview: shown.preview })).status).toBe(200);
		const authority = await forms.db
			.prepare("SELECT grant_reference, approved_origin FROM feedback_outbox WHERE response_id = ?")
			.bind(started.id)
			.first();
		expect(authority).toMatchObject({
			grant_reference: "replacement-reference",
			approved_origin: "https://replacement.example.test",
		});
	});

	it("refuses a preview after an answer save changes the reached revision", async () => {
		await seedConnector();
		const started = await start();
		await answerFeedback(started);
		const prepared = await preview(started);
		const shown = (await prepared.json()) as { preview: string };
		await save(started, "often", { option: "monthly" });

		const done = await complete(started, { feedbackPreview: shown.preview });
		expect(done.status).toBe(409);
		expect(await done.json()).toMatchObject({ feedback: "stale" });
		expect(await count("feedback_outbox", "response_id", started.id)).toBe(0);
		expect(await count("response", "id", started.id)).toBe(1);
		expect(
			await forms.db
				.prepare("SELECT completed_at FROM response WHERE id = ?")
				.bind(started.id)
				.first("completed_at"),
		).toBeNull();
	});

	it("compares the exact frozen projection and authority inside the completion batch", async () => {
		for (const mutation of ["projection", "generation"] as const) {
			await seedConnector();
			const started = await start();
			await answerFeedback(started);
			const prepared = await preview(started);
			const shown = (await prepared.json()) as { preview: string };
			const db = createDb(forms.db);
			const row = await db.select().from(response).where(eq(response.id, started.id)).get();
			expect(row).toBeDefined();
			if (!row) throw new Error("missing fixture response");
			const now = Date.now();
			const copy = await completionCopy(db, row, row.answerRevision, shown.preview, now);

			if (mutation === "projection") {
				await forms.db
					.prepare("UPDATE feedback_preview SET projection_json = ? WHERE id = ?")
					.bind('{"choice":"monthly"}', shown.preview)
					.run();
			} else {
				await forms.db
					.prepare("UPDATE feedback_connector SET generation = 'changed-generation' WHERE id = ?")
					.bind("fixture-connector")
					.run();
			}

			const finished = await runBatch(
				db,
				completeStatements(started.id, row.answerRevision, [], now, copy),
			);
			expect(finished).toEqual([0, 0, 0]);
			expect(await count("feedback_outbox", "response_id", started.id)).toBe(0);
			expect(
				await forms.db
					.prepare("SELECT completed_at FROM response WHERE id = ?")
					.bind(started.id)
					.first("completed_at"),
			).toBeNull();
		}
	});

	it("refuses damaged stored preview data instead of letting it control the payload", async () => {
		await seedConnector();
		const started = await start();
		await answerFeedback(started);
		const prepared = await preview(started);
		const shown = (await prepared.json()) as { preview: string };
		await forms.db
			.prepare("UPDATE feedback_preview SET projection_json = ? WHERE id = ?")
			.bind('{"kind":"feedback","generation":"controlled","choice":"weekly"}', shown.preview)
			.run();

		const done = await complete(started, { feedbackPreview: shown.preview });
		expect(done.status).toBe(409);
		expect(await count("feedback_outbox", "response_id", started.id)).toBe(0);
		expect(
			await forms.db
				.prepare("SELECT completed_at FROM response WHERE id = ?")
				.bind(started.id)
				.first("completed_at"),
		).toBeNull();
	});

	it("refuses a preview after the connector version changes", async () => {
		await seedConnector();
		const started = await start();
		await answerFeedback(started);
		const prepared = await preview(started);
		const shown = (await prepared.json()) as { preview: string };
		await forms.db.prepare("UPDATE feedback_connector SET version = 2").run();

		const done = await complete(started, { feedbackPreview: shown.preview });
		expect(done.status).toBe(409);
		expect(await count("feedback_outbox", "response_id", started.id)).toBe(0);
		expect(
			await forms.db
				.prepare("SELECT completed_at FROM response WHERE id = ?")
				.bind(started.id)
				.first("completed_at"),
		).toBeNull();
	});

	it.each([
		["generation", "replacement-generation"],
		["grant_reference", "replacement-reference"],
		["approved_origin", "https://replacement.example.test"],
	])("refuses a preview when %s changes without a version bump", async (column, value) => {
		await seedConnector();
		const started = await start();
		await answerFeedback(started);
		const prepared = await preview(started);
		const shown = (await prepared.json()) as { preview: string };
		await forms.db.prepare(`UPDATE feedback_connector SET ${column} = ?`).bind(value).run();
		expect((await complete(started, { feedbackPreview: shown.preview })).status).toBe(409);
		expect(await count("feedback_outbox", "response_id", started.id)).toBe(0);
	});

	it("ordinary completion freezes null authority for a legacy connector", async () => {
		await seedConnector();
		await forms.db
			.prepare("UPDATE feedback_connector SET grant_reference = NULL, approved_origin = NULL")
			.run();
		const started = await start();
		await answerFeedback(started);
		const prepared = await preview(started);
		const shown = (await prepared.json()) as { preview: string };
		expect((await complete(started, { feedbackPreview: shown.preview })).status).toBe(200);
		const row = await forms.db
			.prepare("SELECT grant_reference, approved_origin FROM feedback_outbox WHERE response_id = ?")
			.bind(started.id)
			.first();
		expect(row).toMatchObject({ grant_reference: null, approved_origin: null });
	});

	it("asks to prepare an older preview again while allowing completion without the copy", async () => {
		await seedConnector();
		const started = await start();
		await answerFeedback(started);
		const prepared = await preview(started);
		const shown = (await prepared.json()) as { preview: string };
		await forms.db
			.prepare("UPDATE feedback_preview SET connector_generation = NULL WHERE id = ?")
			.bind(shown.preview)
			.run();

		expect((await complete(started, { feedbackPreview: shown.preview })).status).toBe(409);
		expect((await complete(started)).status).toBe(200);
		expect(await count("feedback_outbox", "response_id", started.id)).toBe(0);
	});

	it("does not freeze authority Track would refuse", async () => {
		await seedConnector();
		const started = await start();
		await answerFeedback(started);
		const prepared = await preview(started);
		const shown = (await prepared.json()) as { preview: string };
		await forms.db.prepare("UPDATE feedback_connector SET generation = ''").run();

		const done = await complete(started, { feedbackPreview: shown.preview });
		expect(done.status).toBe(409);
		expect(await count("feedback_outbox", "response_id", started.id)).toBe(0);
		expect(
			await forms.db
				.prepare("SELECT completed_at FROM response WHERE id = ?")
				.bind(started.id)
				.first("completed_at"),
		).toBeNull();
	});

	it("replays a stored completion when the same delayed request loses the preview cleanup", async () => {
		await seedConnector();
		const started = await start();
		await answerFeedback(started);
		const prepared = await preview(started);
		const shown = (await prepared.json()) as { preview: string };
		const db = createDb(forms.db);
		const open = await db.select().from(response).where(eq(response.id, started.id)).get();
		expect(open?.completedAt).toBeNull();
		if (!open) throw new Error("missing fixture response");

		const winner = await complete(started, { feedbackPreview: shown.preview });
		expect(winner.status).toBe(200);
		const before = await forms.db
			.prepare("SELECT * FROM feedback_outbox WHERE response_id = ?")
			.bind(started.id)
			.first();
		expect(before).toBeTruthy();
		expect(await count("feedback_preview", "response_id", started.id)).toBe(0);

		const file = new URL("../../../examples/home-baking.json", import.meta.url);
		const parsed = parseDefinition(JSON.parse(readFileSync(file, "utf8")));
		if (!parsed.ok) throw new Error("The example is not a valid definition");
		await expect(
			completeResponse(db, parsed.definition, open, shown.preview),
		).resolves.toBeUndefined();
		const after = await forms.db
			.prepare("SELECT * FROM feedback_outbox WHERE response_id = ?")
			.bind(started.id)
			.first();
		expect(await count("feedback_outbox", "response_id", started.id)).toBe(1);
		expect(after).toEqual(before);
	});

	it("lets concurrent completions finish once without duplicating the copy", async () => {
		await seedConnector();
		const started = await start();
		await answerFeedback(started);
		const prepared = await preview(started);
		const shown = (await prepared.json()) as { preview: string };
		const [shared, plain] = await Promise.all([
			complete(started, { feedbackPreview: shown.preview }),
			complete(started),
		]);
		expect([shared.status, plain.status]).toEqual([200, 200]);
		expect(await count("response", "id", started.id)).toBe(1);
		expect((await count("feedback_outbox", "response_id", started.id)) <= 1).toBe(true);
	});

	it("writes no copy when withdrawal wins before the completion batch", async () => {
		await seedConnector();
		const started = await start();
		await answerFeedback(started);
		const prepared = await preview(started);
		const shown = (await prepared.json()) as { preview: string };
		const state = await forms.db
			.prepare("SELECT definition_hash, answer_revision FROM response WHERE id = ?")
			.bind(started.id)
			.first<{ definition_hash: string; answer_revision: number }>();
		const db = createDb(forms.db);
		const withdrawn = await runBatch(
			db,
			withdrawStatements({
				responseId: started.id,
				definitionHash: state?.definition_hash ?? "",
				afterCompletion: true,
			}),
		);
		expect(withdrawn.at(-1)).toBe(1);

		const now = Date.now();
		const finished = await runBatch(
			db,
			completeStatements(started.id, state?.answer_revision ?? -1, [], now, {
				previewId: shown.preview,
				definitionHash: state?.definition_hash ?? "",
				formId: "home-baking",
				outboxId: "losing-copy",
				connectorId: "fixture-connector",
				generation: "fixture-generation",
				projection: "{}",
				deliveryId: "losing-delivery",
				sentAt: now,
				payload: "{}",
			}),
		);
		expect(finished).toEqual([0, 0, 0]);
		expect(await count("feedback_outbox", "response_id", started.id)).toBe(0);
	});

	it("removes an unclaimed copy when a finished response is withdrawn", async () => {
		await seedConnector();
		const started = await start();
		await answerFeedback(started);
		const prepared = await preview(started);
		const shown = (await prepared.json()) as { preview: string };
		expect((await complete(started, { feedbackPreview: shown.preview })).status).toBe(200);
		expect(await count("feedback_outbox", "response_id", started.id)).toBe(1);

		const withdrawn = await forms.fetch(`/api/responses/${started.id}`, {
			method: "DELETE",
			headers: bearer(started),
		});
		expect(withdrawn.status).toBe(200);
		expect(await count("feedback_outbox", "response_id", started.id)).toBe(0);
		expect(await count("response", "id", started.id)).toBe(0);
	});
});
