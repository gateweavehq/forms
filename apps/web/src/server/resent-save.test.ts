import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type Progress, RequestFailed } from "../lib/client";
import { SaveQueue } from "../lib/save-queue";
import { createDb, schema } from "./db";
import { faulty, migratedD1 } from "./db/faulty-d1";
import { unownedForm, withOwnedForm } from "./db/made-up";
import { type Form, hashOf } from "./forms";
import {
	completeResponse,
	createResponse,
	findResponse,
	Refusal,
	readAnswers,
	saveProgress,
	withdrawResponse,
} from "./responses";
import { keptApart, medianActiveMs } from "./results";
import { randomToken, sealSecret } from "./secret";

// A save the database committed, whose reply never reached the page. The page cannot tell that
// from a save that failed, so its queue sends it again. The row came out right before: one
// row, no change counted. The time the question was on screen was added a second time.
//
// The page's own queue does the sending here, against the statements the server runs and a
// real local D1 that commits a batch and then fails (`faulty-d1.ts`): what the queue sends
// again is what the server has to recognise, so neither is stood in for.

// `./forms` reads its settings from the Worker's runtime, which is not here.
vi.mock("cloudflare:workers", () => ({ env: {} }));

vi.setConfig({ testTimeout: 30_000, hookTimeout: 60_000 });

let real: D1Database;
let dispose: () => Promise<void>;

beforeAll(async () => {
	({ d1: real, dispose } = await migratedD1("resent-save-test"));
});

it("summarizes the final reached answers when a save lands just before completion", async () => {
	const { db, form, state, row, id } = await begun(real, "tea-completion-timing-race", true);
	state.beforeBatch = async () => {
		await saveProgress(createDb(real), form.definition, row, {
			answer: { question: "why", value: WHY, activeMs: 4200 },
			position: "q:why",
		});
	};
	await completeResponse(db, form.definition, row);

	const completed = await real
		.prepare("SELECT completed_at, reached_active_ms FROM response WHERE id = ?")
		.bind(id)
		.first();
	expect(completed).toEqual({ completed_at: expect.any(Number), reached_active_ms: 4200 });
	expect(await stored(real, id)).toEqual([
		{ question_id: "why", value: JSON.stringify(WHY), active_ms: 4200, changes: 0 },
	]);

	const ownerDb = createDb(real);
	const ownerForm = await ownerDb
		.select()
		.from(schema.form)
		.where(eq(schema.form.id, form.definition.id))
		.get();
	if (!ownerForm) throw new Error("The owner's form was not made");
	const timing = faulty(real);
	expect(
		await medianActiveMs(createDb(timing.database), ownerForm, form.hash, form.definition),
	).toEqual({
		value: 4200,
		pending: false,
	});
	// The legacy check finds no rows to repair. Only that check and the median read run.
	expect(timing.state.sent).toHaveLength(2);
	expect(timing.state.batches).toHaveLength(0);
});

async function branchRace(id: string, required = false) {
	const form = await unownedForm(id);
	const section = form.definition.sections[0];
	const why = section?.type === "questions" && section.questions.find(({ id }) => id === "why");
	if (!why) throw new Error("The form needs a follow-up question");
	why.showIf = { question: "drink", is: "yes" };
	why.required = required;
	form.hash = await hashOf(form.definition);
	const { database, state } = faulty(real);
	const db = createDb(database);
	const started = await createResponse(db, form, "phone");
	const row = await findResponse(db, started.id, started.secret);
	if (!row) throw new Error("The response was not made");
	// Both saves finish within the same clock tick, including the response's updated_at.
	vi.spyOn(Date, "now").mockReturnValue(1000);
	await saveProgress(db, form.definition, row, {
		answer: { question: "drink", value: { option: "no" }, activeMs: 1000 },
	});
	// An older write left a stored answer in the branch that is currently closed.
	await real
		.prepare(
			"INSERT INTO answer (response_id, question_id, item_id, value, active_ms, changes, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
		)
		.bind(row.id, "why", "", required ? null : JSON.stringify(WHY), 3200, 0, 1)
		.run();
	const before = await findResponse(db, row.id, started.secret);
	if (!before) throw new Error("The response was not found before completion");
	return { db, form, state, started, before };
}

it.each([false, true])(
	"keeps a followed-up answer after the branch opens (winner completes: %s)",
	async (finishWinner) => {
		const { db, form, state, started, before } = await branchRace(
			`tea-completion-branch-${finishWinner}`,
		);
		state.beforeBatch = async () => {
			const winning = createDb(real);
			await saveProgress(winning, form.definition, before, {
				answer: { question: "drink", value: { option: "yes" }, activeMs: 0 },
			});
			const latest = await findResponse(winning, started.id, started.secret);
			expect(latest).toMatchObject({
				updatedAt: before.updatedAt,
				answerRevision: before.answerRevision + 1,
				answersVersion: before.answersVersion,
			});
			if (finishWinner && latest) await completeResponse(winning, form.definition, latest);
		};
		await completeResponse(db, form.definition, before);
		expect(await stored(real, started.id)).toEqual([
			{
				question_id: "drink",
				value: JSON.stringify({ option: "yes" }),
				active_ms: 1000,
				changes: 1,
			},
			{ question_id: "why", value: JSON.stringify(WHY), active_ms: 3200, changes: 0 },
		]);
		expect(await findResponse(db, started.id, started.secret)).toMatchObject({
			completedAt: 1000,
			reachedActiveMs: 4200,
		});
	},
);

it("keeps a reached answer when a save from the previous Worker wins", async () => {
	const { db, form, state, started, before } = await branchRace("tea-completion-legacy-save");
	state.beforeBatch = async () => {
		// The previous Worker writes the answer and touches the response without knowing the revision.
		await real.batch([
			real
				.prepare(
					"UPDATE answer SET value = ?, changes = changes + 1, updated_at = ? WHERE response_id = ? AND question_id = ?",
				)
				.bind(JSON.stringify({ option: "yes" }), 1000, started.id, "drink"),
			real
				.prepare("UPDATE response SET updated_at = ? WHERE id = ? AND completed_at IS NULL")
				.bind(1000, started.id),
		]);
	};
	await completeResponse(db, form.definition, before);
	expect(await stored(real, started.id)).toContainEqual({
		question_id: "why",
		value: JSON.stringify(WHY),
		active_ms: 3200,
		changes: 0,
	});
	expect(await findResponse(db, started.id, started.secret)).toMatchObject({
		answerRevision: before.answerRevision + 1,
		completedAt: 1000,
		reachedActiveMs: 4200,
	});
});

it("refuses completion when the winning save opens an unanswered required question", async () => {
	const { db, form, state, started, before } = await branchRace("tea-completion-required", true);
	state.beforeBatch = () =>
		saveProgress(createDb(real), form.definition, before, {
			answer: { question: "drink", value: { option: "yes" }, activeMs: 0 },
		});
	const completion = completeResponse(db, form.definition, before);
	await expect(completion).rejects.toBeInstanceOf(Refusal);
	await expect(completion).rejects.toMatchObject({ status: 422, details: { missing: ["q:why"] } });
	expect(await findResponse(db, started.id, started.secret)).toMatchObject({
		completedAt: null,
		reachedActiveMs: null,
	});
	expect(await stored(real, started.id)).toContainEqual({
		question_id: "why",
		value: null,
		active_ms: 3200,
		changes: 0,
	});
});

it("returns not found when a withdrawal wins before the completion batch", async () => {
	const { db, form, state, row } = await begun(real, "tea-completion-withdrawn");
	state.beforeBatch = async () => {
		expect(await withdrawResponse(createDb(real), form.definition, row, form)).toBe("withdrawn");
	};
	await expect(completeResponse(db, form.definition, row)).rejects.toMatchObject({ status: 404 });
});

it("returns a retryable conflict when answer saves keep winning every completion attempt", async () => {
	const { db, form, state, row, id } = await begun(real, "tea-completion-busy");
	const win = async () => {
		await saveProgress(createDb(real), form.definition, row, {
			answer: { question: "why", value: WHY, activeMs: 1 },
		});
		state.beforeBatch = win;
	};
	state.beforeBatch = win;
	const before = state.batches.length;
	await expect(completeResponse(db, form.definition, row)).rejects.toMatchObject({ status: 409 });
	expect(state.batches.length - before).toBe(3);
	expect(await stored(real, id)).toEqual([
		{ question_id: "why", value: JSON.stringify(WHY), active_ms: 3, changes: 0 },
	]);
});

it("does not advance the answer revision for a save retry or a position-only save", async () => {
	const { db, form, row, id } = await begun(real, "tea-completion-save-retry");
	const progress = { answer: { question: "why", value: WHY, activeMs: 1 }, save: "d".repeat(32) };
	await saveProgress(db, form.definition, row, progress);
	await saveProgress(db, form.definition, row, progress);
	await saveProgress(db, form.definition, row, { position: "q:drink" });
	const saved = await db.select().from(schema.response).where(eq(schema.response.id, id)).get();
	expect(saved).toMatchObject({
		answerRevision: 1,
		answersVersion: row.answersVersion,
		position: "q:drink",
	});
});

afterAll(async () => {
	await dispose?.();
});

// A reply that is lost is a failed query to the server, which logs it. Not what is tested here.
beforeEach(() => {
	vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
	vi.restoreAllMocks();
});

const WHY = "Because the kettle is next to my desk";

interface AnswerRow {
	question_id: string;
	value: string | null;
	active_ms: number;
	changes: number;
}

async function stored(d1: D1Database, responseId: string): Promise<AnswerRow[]> {
	const { results } = await d1
		.prepare(
			"select question_id, value, active_ms, changes from answer where response_id = ? order by question_id",
		)
		.bind(responseId)
		.all<AnswerRow>();
	return results;
}

function positionOf(d1: D1Database, responseId: string) {
	return d1
		.prepare("SELECT position, updated_at FROM response WHERE id = ?")
		.bind(responseId)
		.first<{ position: string; updated_at: number }>();
}

/** Seeds the rows as the earlier Worker did, before the revision privacy column existed. */
async function beginOnPreviousSchema(d1: D1Database, form: Form) {
	const id = randomToken(12);
	const secret = randomToken(32);
	const now = Date.now();
	await d1.batch([
		d1
			.prepare("INSERT INTO definition (hash, form_id, json) VALUES (?, ?, ?)")
			.bind(form.hash, form.definition.id, JSON.stringify(form.definition)),
		d1
			.prepare(`INSERT INTO response
			(id, form_id, definition_hash, answers_version, secret_seal, device, created_at, updated_at)
			VALUES (?, ?, ?, 1, ?, 'phone', ?, ?)`)
			.bind(id, form.definition.id, form.hash, await sealSecret(id, secret), now, now),
	]);
	return { id, secret };
}

/** A response to the made-up tea form, on a database that fails when told to. */
async function begun(d1: D1Database, id: string, owned = false, beforeEntryPrivacy = false) {
	const { database, state } = faulty(d1);
	const db = createDb(database);
	const form = owned ? (await withOwnedForm(d1, id)).form : await unownedForm(id);
	const started = beforeEntryPrivacy
		? await beginOnPreviousSchema(d1, form)
		: await createResponse(db, form, "phone");
	const row = await findResponse(db, started.id, started.secret);
	if (!row) throw new Error("The response was not made");
	return { db, form, state, row, id: started.id };
}

/**
 * A page: its queue, sending to the server's own save. A failure of the server's reaches the
 * queue as the 500 the API answers it with. `failed` resolves the next time a sending fails,
 * and `sent` lists what was sent, each sending.
 */
function page({ db, form, row }: Awaited<ReturnType<typeof begun>>) {
	const sent: Progress[] = [];
	let heard: (() => void) | undefined;
	const queue = new SaveQueue(
		async (progress) => {
			sent.push(progress);
			try {
				await saveProgress(db, form.definition, row, progress);
			} catch {
				throw new RequestFailed(500);
			}
		},
		(failing) => {
			if (failing) heard?.();
		},
		() => {
			throw new Error("The server refused a save");
		},
	);
	const failed = () =>
		new Promise<void>((resolve) => {
			heard = resolve;
		});
	/** Sends one save and waits until it has arrived, losing the reply `losses` times first. */
	async function save(progress: Progress, losses = 0, state?: { batchLosses: number }) {
		for (let lost = 0; lost < losses; lost++) {
			if (!state) throw new Error("Losing a reply takes the database's state");
			state.batchLosses = 1;
			const failure = failed();
			if (lost === 0) queue.push(progress);
			else queue.retry();
			await failure;
		}
		if (losses === 0) queue.push(progress);
		else queue.retry();
		await queue.settled();
		queue.stop();
	}
	return { queue, sent, save };
}

describe("a save whose reply was lost", () => {
	it.each([
		["an example", false],
		["a form someone owns", true],
	])(
		"is stored once, with its time once, when the page sends it again, for %s",
		async (_w, owned) => {
			const response = await begun(real, `tea-lost-${owned}`, owned);
			const { sent, save } = page(response);
			const before = response.state.batches.length;

			await save(
				{ answer: { question: "why", value: WHY, activeMs: 900 }, position: "q:why" },
				1,
				response.state,
			);

			// It went twice, the same both times, and the database took both batches.
			expect(sent).toHaveLength(2);
			expect(sent[1]).toEqual(sent[0]);
			expect(response.state.batches).toHaveLength(before + 2);
			expect(await stored(real, response.id)).toEqual([
				{ question_id: "why", value: JSON.stringify(WHY), active_ms: 900, changes: 0 },
			]);
		},
	);

	it("is stored once however often the reply is lost", async () => {
		const response = await begun(real, "tea-lost-thrice");
		const { sent, save } = page(response);
		await save({ answer: { question: "why", value: WHY, activeMs: 900 } }, 3, response.state);
		expect(sent).toHaveLength(4);
		expect(await stored(real, response.id)).toMatchObject([{ active_ms: 900, changes: 0 }]);
	});

	it("counts a changed answer's change once and its time once", async () => {
		const response = await begun(real, "tea-lost-change");
		const { save } = page(response);
		await save({ answer: { question: "drink", value: { option: "yes" }, activeMs: 900 } });
		await save(
			{ answer: { question: "drink", value: { option: "no" }, activeMs: 500 } },
			1,
			response.state,
		);
		expect(await stored(real, response.id)).toEqual([
			{ question_id: "drink", value: '{"option":"no"}', active_ms: 1_400, changes: 1 },
		]);
	});

	it("leaves the next save of the same answer to be applied as any other", async () => {
		const response = await begun(real, "tea-lost-then-more");
		const { save, sent } = page(response);
		await save(
			{ answer: { question: "drink", value: { option: "yes" }, activeMs: 900 } },
			1,
			response.state,
		);
		// The person comes back to the card and leaves it with the same answer: another save,
		// with a mark of its own, whose time counts.
		await save({ answer: { question: "drink", value: { option: "yes" }, activeMs: 300 } });
		expect(await stored(real, response.id)).toMatchObject([{ active_ms: 1_200, changes: 0 }]);
		// And then changes it.
		await save({ answer: { question: "drink", value: { option: "no" }, activeMs: 200 } });
		expect(await stored(real, response.id)).toEqual([
			{ question_id: "drink", value: '{"option":"no"}', active_ms: 1_400, changes: 1 },
		]);
		const marks = sent.map((progress) => progress.save);
		expect(marks[1]).toBe(marks[0]);
		expect(new Set(marks).size).toBe(3);
	});

	it("still stores nothing, and then everything once, when the save failed before it was committed", async () => {
		const response = await begun(real, "tea-failed-first");
		const { queue, sent } = page(response);
		response.state.batchFailures = 1;
		queue.push({ answer: { question: "why", value: WHY, activeMs: 900 } });
		await vi.waitFor(() => expect(sent).toHaveLength(1));
		await vi.waitFor(async () => expect(await stored(real, response.id)).toEqual([]));
		queue.retry();
		await queue.settled();
		queue.stop();
		expect(await stored(real, response.id)).toMatchObject([{ active_ms: 900, changes: 0 }]);
	});
});

describe("a save without a mark, from a page older than the marks", () => {
	it("is added each time it arrives, as it always was", async () => {
		const { db, form, row, id } = await begun(real, "tea-no-mark");
		const save = { answer: { question: "why", value: WHY, activeMs: 900 }, position: "q:why" };
		await saveProgress(db, form.definition, row, save);
		await saveProgress(db, form.definition, row, save);
		expect(await stored(real, id)).toEqual([
			{ question_id: "why", value: JSON.stringify(WHY), active_ms: 1_800, changes: 0 },
		]);
		const changed = { answer: { question: "why", value: "No reason", activeMs: 500 } };
		await saveProgress(db, form.definition, row, changed);
		await saveProgress(db, form.definition, row, changed);
		expect(await stored(real, id)).toMatchObject([{ active_ms: 2_800, changes: 1 }]);
	});

	it("is added after a marked save too, and a marked one after it", async () => {
		const { db, form, row, id } = await begun(real, "tea-mixed-marks");
		const answer = { question: "why", value: WHY, activeMs: 100 };
		const mark = "0123456789abcdef0123456789abcdef";
		await saveProgress(db, form.definition, row, { answer, save: mark });
		// The older page, open in another tab.
		await saveProgress(db, form.definition, row, { answer });
		await saveProgress(db, form.definition, row, { answer });
		expect(await stored(real, id)).toMatchObject([{ active_ms: 300 }]);
		await saveProgress(db, form.definition, row, { answer, save: "f".repeat(32) });
		expect(await stored(real, id)).toMatchObject([{ active_ms: 400, changes: 0 }]);
	});
});

describe("a mark that arrives with another answer", () => {
	// No page of ours sends one: the queue marks a save once and never changes what it holds.
	// But the request is answered "saved", so the answer has to be: it is a save like any other.
	it("is stored: only a save whose mark and answer the row both has was applied before", async () => {
		const { db, form, row, id } = await begun(real, "tea-mark-reused");
		const save = "0123456789abcdef0123456789abcdef";
		await saveProgress(db, form.definition, row, {
			answer: { question: "drink", value: { option: "yes" }, activeMs: 900 },
			save,
		});
		await saveProgress(db, form.definition, row, {
			answer: { question: "drink", value: { option: "no" }, activeMs: 500 },
			save,
		});
		expect(await stored(real, id)).toEqual([
			{ question_id: "drink", value: '{"option":"no"}', active_ms: 1_400, changes: 1 },
		]);
		// A row keeps its own last mark: the same mark on another question is a save of that one.
		await saveProgress(db, form.definition, row, {
			answer: { question: "why", value: WHY, activeMs: 300 },
			save,
		});
		expect(await stored(real, id)).toEqual([
			{ question_id: "drink", value: '{"option":"no"}', active_ms: 1_400, changes: 1 },
			{ question_id: "why", value: JSON.stringify(WHY), active_ms: 300, changes: 0 },
		]);
	});
});

describe("a response open on two devices", () => {
	it("counts each device's save, and a resend of either once", async () => {
		const response = await begun(real, "tea-two-devices");
		const phone = page(response);
		const desk = page(response);
		const answer = (activeMs: number) => ({
			answer: { question: "why", value: WHY, activeMs },
		});
		// The same answer, given on each: two saves, each with a mark of its own.
		await phone.save(answer(900));
		await desk.save(answer(700), 1, response.state);
		expect(phone.sent[0]?.save).not.toBe(desk.sent[0]?.save);
		expect(await stored(real, response.id)).toMatchObject([{ active_ms: 1_600, changes: 0 }]);
		// Each goes on, and loses a reply in turn.
		await phone.save(answer(50), 1, response.state);
		await desk.save(
			{ answer: { question: "why", value: "No reason", activeMs: 25 } },
			1,
			response.state,
		);
		expect(await stored(real, response.id)).toEqual([
			{ question_id: "why", value: '"No reason"', active_ms: 1_675, changes: 1 },
		]);
	});

	it("recognises a resend that another device's save of the same answer came before", async () => {
		// The regression FRM-7 names: the phone's first save reaches the database, its reply is
		// lost, the desk writes the answer before the phone's retry arrives. The retry must not
		// put its older answer back or count its time again.
		const response = await begun(real, "tea-two-devices-between");
		const { db, form, row, id } = response;
		const phone = {
			answer: { question: "why", value: WHY, activeMs: 900 },
			position: "q:drink",
			save: "a".repeat(32),
		};
		const desk = {
			answer: { question: "why", value: "No reason", activeMs: 700 },
			position: "q:why",
			save: "d".repeat(32),
		};
		await saveProgress(db, form.definition, row, phone);
		await saveProgress(db, form.definition, row, desk);
		const newerPosition = await positionOf(real, id);
		await saveProgress(db, form.definition, row, phone);
		expect(await stored(real, id)).toEqual([
			{ question_id: "why", value: '"No reason"', active_ms: 1_600, changes: 1 },
		]);
		expect(newerPosition?.position).toBe("q:why");
		expect(await positionOf(real, id)).toEqual(newerPosition);
	});
});

describe("a response begun before the column for the mark existed", () => {
	it("goes on mid-survey: its rows are added to, and a resend is recognised from the next save on", async () => {
		const old = await migratedD1("resent-save-before-test", { before: "0007_" });
		try {
			const response = await begun(old.d1, "tea-before", false, true);
			const { db, form, row, id } = response;
			// An answer as the server wrote it before the migration: the statement it ran then.
			await old.d1
				.prepare(
					`INSERT INTO answer (response_id, question_id, item_id, value, active_ms, changes, updated_at)
					VALUES (?, 'drink', '', '{"option":"yes"}', 900, 0, 1), (?, 'why', '', ?, 400, 0, 1)`,
				)
				.bind(id, id, JSON.stringify(WHY))
				.run();
			await old.migrateRest();

			// What it had is read as it was.
			expect((await readAnswers(db, id)).questions).toEqual({
				drink: { value: { option: "yes" }, activeMs: 900, changes: 0 },
				why: { value: WHY, activeMs: 400, changes: 0 },
			});
			// The new page saves the same answer again, and loses the reply: the row had no mark,
			// so the save is applied, once.
			const { save } = page(response);
			await save(
				{ answer: { question: "why", value: WHY, activeMs: 100 }, position: "q:why" },
				1,
				response.state,
			);
			// And changes the other, the same way.
			await save(
				{ answer: { question: "drink", value: { option: "no" }, activeMs: 500 } },
				1,
				response.state,
			);
			// A page from before, still open in a tab, sends no mark and is taken as before.
			await saveProgress(db, form.definition, row, {
				answer: { question: "why", value: WHY, activeMs: 50 },
			});
			expect(await stored(old.d1, id)).toEqual([
				{ question_id: "drink", value: '{"option":"no"}', active_ms: 1_400, changes: 1 },
				{ question_id: "why", value: JSON.stringify(WHY), active_ms: 550, changes: 0 },
			]);
		} finally {
			await old.dispose();
		}
	});
});

describe("the applied-save rows", () => {
	const count = async (d1: D1Database, responseId: string) =>
		(
			await d1
				.prepare("SELECT COUNT(*) AS n FROM response_save WHERE response_id = ?")
				.bind(responseId)
				.first<{ n: number }>()
		)?.n ?? 0;

	const storeWithPreviousWorker = (d1: D1Database, id: string, mark: string) =>
		d1
			.prepare(
				`INSERT INTO answer (response_id, question_id, item_id, value, active_ms, changes, updated_at, save_id)
				VALUES (?, 'why', '', ?, 900, 0, 1, ?)`,
			)
			.bind(id, JSON.stringify(WHY), mark)
			.run();

	it("backfills marks only for open responses and recognises a pre-migration resend", async () => {
		const old = await migratedD1("resent-save-ledger-migration-test", { before: "0009_" });
		try {
			const response = await begun(old.d1, "tea-before-ledger", false, true);
			const { db, form, row, id } = response;
			const completed = await begun(old.d1, "tea-complete-before-ledger", false, true);
			const mark = "a".repeat(32);
			await storeWithPreviousWorker(old.d1, id, mark);
			await storeWithPreviousWorker(old.d1, completed.id, mark);
			await old.d1
				.prepare("UPDATE response SET completed_at = 2 WHERE id = ?")
				.bind(completed.id)
				.run();
			await old.migrateRest();
			expect(await count(old.d1, id)).toBe(1);
			expect(await count(old.d1, completed.id)).toBe(0);

			const phone = { answer: { question: "why", value: WHY, activeMs: 900 }, save: mark };
			const desk = {
				answer: { question: "why", value: "No reason", activeMs: 700 },
				save: "d".repeat(32),
			};
			await saveProgress(db, form.definition, row, desk);
			await saveProgress(db, form.definition, row, phone);
			expect(await stored(old.d1, id)).toEqual([
				{ question_id: "why", value: '"No reason"', active_ms: 1_600, changes: 1 },
			]);
		} finally {
			await old.dispose();
		}
	});

	it("recognises a retry after the previous Worker stored its answer without the ledger", async () => {
		const { db, form, row, id } = await begun(real, "tea-old-worker-save");
		const mark = "b".repeat(32);
		await storeWithPreviousWorker(real, id, mark);
		await real
			.prepare("UPDATE response SET position = ?, updated_at = ? WHERE id = ?")
			.bind("q:why", 2, id)
			.run();
		expect(await count(real, id)).toBe(0);
		await saveProgress(db, form.definition, row, {
			answer: { question: "why", value: WHY, activeMs: 900 },
			position: "q:drink",
			save: mark,
		});
		expect(await positionOf(real, id)).toEqual({ position: "q:why", updated_at: 2 });
		expect(await stored(real, id)).toEqual([
			{ question_id: "why", value: JSON.stringify(WHY), active_ms: 900, changes: 0 },
		]);
		expect(await count(real, id)).toBe(1);
	});

	it("removes marks when the previous Worker completes a response", async () => {
		const { db, form, row, id } = await begun(real, "tea-old-worker-complete");
		await saveProgress(db, form.definition, row, {
			answer: { question: "why", value: WHY, activeMs: 100 },
			save: "c".repeat(32),
		});
		expect(await count(real, id)).toBe(1);
		await real.prepare("UPDATE response SET completed_at = 2 WHERE id = ?").bind(id).run();
		expect(await count(real, id)).toBe(0);
	});

	it("go when the response is completed or withdrawn", async () => {
		const completed = await begun(real, "tea-ledger-complete");
		const save = {
			answer: { question: "why", value: WHY, activeMs: 100 },
			save: "c".repeat(32),
		};
		await saveProgress(completed.db, completed.form.definition, completed.row, save);
		expect(await count(real, completed.id)).toBe(1);
		await completeResponse(completed.db, completed.form.definition, completed.row);
		expect(await count(real, completed.id)).toBe(0);

		const withdrawn = await begun(real, "tea-ledger-withdraw");
		await saveProgress(withdrawn.db, withdrawn.form.definition, withdrawn.row, {
			answer: { question: "why", value: WHY, activeMs: 100 },
			save: "b".repeat(32),
		});
		expect(await count(real, withdrawn.id)).toBe(1);
		expect(
			await withdrawResponse(
				withdrawn.db,
				withdrawn.form.definition,
				withdrawn.row,
				withdrawn.form,
			),
		).toBe("withdrawn");
		expect(await count(real, withdrawn.id)).toBe(0);
	});
});

it("keeps the newest marks of a response, and answers a resent one of them as before", async () => {
	const { db, form, row, id } = await begun(real, "tea-save-marks");
	const save = (mark: string, value: string) =>
		saveProgress(db, form.definition, row, {
			answer: { question: "why", value, activeMs: 100 },
			save: mark,
		});
	const marks = Array.from({ length: 40 }, (_, n) => n.toString(16).padStart(32, "0"));
	for (const [n, mark] of marks.entries()) await save(mark, `answer ${n}`);
	const kept = async () =>
		(
			await real
				.prepare("SELECT save_id FROM response_save WHERE response_id = ? ORDER BY save_id")
				.bind(id)
				.all<{ save_id: string }>()
		).results.map(({ save_id }) => save_id);
	expect(await kept()).toEqual(marks.slice(-32));
	const before = await stored(real, id);
	await save(marks[20] as string, "answer 20");
	expect(await stored(real, id)).toEqual(before);
	expect(await kept()).toEqual(marks.slice(-32));
});

it("reads a kept-apart row that has a member written as undefined", () => {
	expect(keptApart('{"a":"\\"constructor\\":undefined","constructor":undefined}')).toEqual({
		a: '"constructor":undefined',
	});
});
