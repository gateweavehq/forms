import {
	ANSWERS_VERSION,
	type AnswerValue,
	answerValueSchema,
	type Definition,
	definitionSchema,
	detachedQuestions,
	detachedQuestionsShown,
	type EmbedContext,
	isAnswered,
	isChoices,
	ownEntry,
	placesOf,
	type Question,
	reachedAnswers,
	referencedQuestions,
	unansweredRequired,
	withAnswer,
	withdrawalOf,
} from "@gateweave/forms-schema";
import { and, eq, isNull } from "drizzle-orm";
import * as v from "valibot";
import { strings } from "../lib/strings";
import { readAnswers } from "./answer-store";
import { type Database, runBatch } from "./db";
import { definition as definitions, detachedAnswer, response, responseSave } from "./db/schema";
import { completionCopy, feedbackPreviewCurrent, feedbackStale } from "./feedback";
import type { Form } from "./forms";
import { Refusal } from "./refusal";
import { asId, markedToken, randomToken, sealSecret, secretMatches } from "./secret";
import {
	completeStatements,
	type DetachedAuthority,
	keepApartExampleStatement,
	keepApartLeaseStatement,
	keepApartStatement,
	type Statement,
	startStatements,
	withdrawStatements,
} from "./statements";

export type Device = "phone" | "tablet" | "desk";

export type ResponseRow = typeof response.$inferSelect;

export { Refusal } from "./refusal";

/** One answer as it arrives: the question, the item for a block's question, and what was given. */
export interface IncomingAnswer {
	question: string;
	item?: string | undefined;
	/** `null` when the question was shown and left without an answer. */
	value: unknown;
	/** Milliseconds the question was on screen, in a visible tab, this time. */
	activeMs: number;
}

/**
 * Starts a response and makes its secret. The secret is returned once and never stored: the
 * database keeps a seal that proves it.
 */
export async function createResponse(
	db: Database,
	form: Form,
	device: Device,
	embed?: { context?: EmbedContext; origin: string },
	mark?: string,
): Promise<{ id: string; secret: string }> {
	// A page marks each form it opened. The primary key then decides: however often the start
	// arrives, at once or after a lost reply, one response is made and each is answered with it.
	const formId = form.definition.id;
	const token = mark ? await markedToken(mark, `id ${formId}`, 12) : randomToken(12);
	const secret = mark ? await markedToken(mark, `secret ${formId}`, 32) : randomToken(32);
	// A marked start sent again keeps the id it was first given, also one an earlier version made.
	const id = mark && (await findResponse(db, token, secret)) ? token : asId(token);
	const now = Date.now();
	const json = JSON.stringify(form.definition);
	const seal = await sealSecret(id, secret);
	if (form.ownerId === null) {
		// An example served from its file: there is no row whose state could have changed.
		await db.batch([
			// Kept once per content. A form that has not changed adds nothing here.
			db.insert(definitions).values({ hash: form.hash, formId, json }).onConflictDoNothing(),
			db
				.insert(response)
				.values({
					id,
					formId,
					definitionHash: form.hash,
					answersVersion: ANSWERS_VERSION,
					secretSeal: seal,
					device,
					embedContext: embed?.context ? JSON.stringify(embed.context) : null,
					createdAt: now,
					updatedAt: now,
				})
				.onConflictDoNothing(),
		]);
		return { id, secret };
	}
	// "Still open" is asked again by the statements themselves. The form was read a moment ago,
	// and its owner can close or delete it in between: a response written after its form was
	// deleted would lie under an id nobody owns, where no one could find or delete it.
	const changed = await runBatch(
		db,
		startStatements({
			id,
			formId,
			hash: form.hash,
			json,
			answersVersion: ANSWERS_VERSION,
			seal,
			device,
			embedContext: embed?.context ? JSON.stringify(embed.context) : null,
			embedOrigin: embed?.origin,
			now,
			entryMode: form.entryMode,
			entrySeal: form.entrySeal,
			entryGeneration: form.entryGeneration,
			entryExpiresAt: form.entryExpiresAt,
		}),
	);
	// Nothing written for a marked start: either this mark has its response already, or the
	// form stopped taking answers.
	if (!changed.at(-1) && !(mark && (await findResponse(db, id, secret))))
		throw new Refusal(404, "There is no such form.");
	return { id, secret };
}

/** Definitions already read, by hash. A hash names one content for good, so this never goes stale. */
const stored = new Map<string, Definition>();

/**
 * The definition a response was started under. Its answers are checked against this one, not
 * against the form as it is today: an option the person chose must not become invalid because
 * the form's author renamed it since.
 */
export async function definitionOf(db: Database, row: ResponseRow): Promise<Definition> {
	const known = stored.get(row.definitionHash);
	if (known) return known;
	const found = await db
		.select({ json: definitions.json })
		.from(definitions)
		.where(eq(definitions.hash, row.definitionHash))
		.get();
	if (!found) throw new Error("A response's definition is missing");
	const read = v.parse(definitionSchema, JSON.parse(found.json));
	stored.set(row.definitionHash, read);
	return read;
}

/**
 * The response with this id, when the secret is its own. A wrong secret and an unknown id give
 * the same nothing, so an id alone tells nobody whether a response exists.
 */
export async function findResponse(
	db: Database,
	id: string,
	secret: string,
): Promise<ResponseRow | undefined> {
	const row = await db.select().from(response).where(eq(response.id, id)).get();
	if (!row) return undefined;
	return (await secretMatches(id, secret, row.secretSeal)) ? row : undefined;
}

export { readAnswers } from "./answer-store";

/** JSON with every object's keys in order, so that the same value is always the same text. */
function stableJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
	if (typeof value === "object" && value !== null) {
		const entries = Object.entries(value)
			.filter(([, inner]) => inner !== undefined)
			.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
		return `{${entries.map(([key, inner]) => `${JSON.stringify(key)}:${stableJson(inner)}`).join(",")}}`;
	}
	return JSON.stringify(value);
}

/**
 * A checked value as the text that is stored. Options chosen in another order are the same
 * answer, so they are put in the question's order first: a change is counted by comparing texts.
 */
function storedValue(question: Question, value: AnswerValue): string {
	if (question.type === "multiple_choice" && isChoices(value)) {
		const order = question.options.map((option) => option.id);
		const options = [...value.options].sort((a, b) => order.indexOf(a) - order.indexOf(b));
		return stableJson({ ...value, options });
	}
	return stableJson(value);
}

/** Checks an arriving answer against the form, and returns it as it will be stored. */
function checkAnswer(
	definition: Definition,
	incoming: IncomingAnswer,
): { questionId: string; itemId: string; value: string | null } {
	const places = placesOf(definition);
	const place = places.questions.get(incoming.question);
	if (!place) throw new Refusal(400, "This form has no such question.");
	const { question } = place;
	if (question.detached) {
		// Storing it here would link it to the response, which is what detaching promises not to do.
		throw new Refusal(400, "This question's answer is stored apart, not with the response.");
	}
	const inBlock = place.part !== undefined;
	if (inBlock !== (incoming.item !== undefined)) {
		throw new Refusal(
			400,
			inBlock
				? "This question is asked for each item, so the answer has to name its item."
				: "This question is not asked for each item.",
		);
	}
	if (incoming.item !== undefined) {
		const item = places.items.get(incoming.item);
		if (item?.section.id !== place.section.id) {
			throw new Refusal(400, "This question is not asked about that item.");
		}
	}
	const itemId = incoming.item ?? "";
	if (incoming.value === null) return { questionId: question.id, itemId, value: null };
	const parsed = v.safeParse(answerValueSchema(question), incoming.value);
	if (!parsed.success) throw new Refusal(400, "This is not an answer the question can take.");
	return { questionId: question.id, itemId, value: storedValue(question, parsed.output) };
}

/**
 * A save's mark, exactly as the page makes it: 16 random bytes in hex. It is the same when the
 * page sends the save again because no reply came, and another for the next save.
 */
const SAVE_MARK = /^[0-9a-f]{32}$/;

/**
 * The mark a request came with, or none. Anything that is not a mark is none, and is never a
 * reason to refuse: a save without a mark is stored as saves always were, so the worst a bad
 * mark can do is let a time count twice. Refusing would lose the answer.
 */
export function saveMarkOf(given: string | null | undefined): string | undefined {
	return given != null && SAVE_MARK.test(given) ? given : undefined;
}

/**
 * A detached send's mark, in its own namespace so it can never be a response save's. A bad one
 * is no mark and never a refusal: the worst it can do is store a retried send twice.
 */
export function detachedSaveMarkOf(given: string | null | undefined): string | undefined {
	return given != null && /^x[0-9a-f]{32}$/.test(given) ? given : undefined;
}

/** A step's key, as the flow writes them. Stored as given: only the browser reads it back. */
const POSITION = /^[sqif]:[a-z0-9_:-]{1,140}$/;

/**
 * Stores an answer as it is given, and where the person is now. The time adds up over visits,
 * and a change is counted when an answer that was there is replaced by a different one. The
 * server counts: what a browser says about its own changes is not evidence.
 *
 * A save can arrive twice: the database commits it, the reply is lost, and the page, which
 * cannot tell that from a save that failed, sends it again. So the page marks each save
 * (`save`), and the answer's row keeps the mark of the save that last wrote it. A save whose
 * mark and value the row already has was applied: it writes nothing, deletes nothing, and is
 * answered as it was the first time. Anything else is a save like any other: one without a
 * mark, from a page older than the marks, and one whose mark the row has with another value,
 * which no page of ours sends and which must not be answered "saved" without being stored.
 */
export async function saveProgress(
	db: Database,
	definition: Definition,
	row: ResponseRow,
	progress: {
		answer?: IncomingAnswer | undefined;
		position?: string | undefined;
		save?: string | undefined;
	},
): Promise<void> {
	if (row.completedAt !== null) throw new Refusal(409, "This response is complete.");
	if (progress.position !== undefined && !POSITION.test(progress.position)) {
		throw new Refusal(400, "This is not a place in a form.");
	}
	const now = Date.now();
	// "Still open" is asked again inside each statement. The check above read the row a moment
	// ago, and a request that completes the response can arrive between the two: a completed
	// response must not change, whichever of them the database runs first.
	const touch = db
		.update(response)
		.set({
			updatedAt: now,
			...(progress.position === undefined ? {} : { position: progress.position }),
		})
		.where(and(eq(response.id, row.id), isNull(response.completedAt)));
	if (!progress.answer) {
		const touched = await touch;
		if (touched.meta.changes === 0) throw new Refusal(409, "This response is complete.");
		return;
	}
	const checked = checkAnswer(definition, progress.answer);
	// An answer that other questions' rules look at can close them. What was answered under
	// them is taken back with it, here and now: a person who changes "stopped" to "never" has
	// withdrawn why they stopped, whether or not they go on to finish. Kept until completion,
	// it would sit in the results of every response that was not finished.
	const stale = ruledBy(definition).has(checked.questionId)
		? reachedAnswers(
				definition,
				withAnswer(
					await readAnswers(db, row.id),
					checked.questionId,
					checked.itemId === "" ? undefined : checked.itemId,
					{
						value: checked.value === null ? null : (JSON.parse(checked.value) as AnswerValue),
						activeMs: 0,
						changes: 0,
					},
				),
			).unreached
		: [];
	// Written as SQL, because the insert has to be conditional too and Drizzle's cannot be.
	// SQLite evaluates every right-hand side of the update against the row as it was.
	// The answer is a value of the statement (`?4`), never part of its text: the text is what a
	// failure logs.
	//
	// A save the database already applied has its mark in `response_save`. The answer's row alone
	// cannot say so after another device's save wrote the answer since, so the batch first makes
	// the mark pending, every write asks for that pending row, and the last statement clears it.
	// One whose row was already there stays a read that changes nothing and is answered as saved.
	const writable = (responseAt: number, questionAt: number, itemAt: number, saveAt: number) =>
		`(?${saveAt} IS NULL OR EXISTS (SELECT 1 FROM response_save WHERE response_id = ?${responseAt} AND question_id = ?${questionAt} AND item_id = ?${itemAt} AND save_id IS ?${saveAt} AND pending = 1))`;
	const mark = progress.save ?? null;
	// During rollout the previous Worker can save an answer without recording its mark in
	// the ledger. If its row still proves the save was applied, record it as already done.
	const currentAnswerWithMark = `SELECT 1 FROM answer WHERE response_id = ?1
		AND question_id = ?2 AND item_id = ?3 AND save_id IS ?5`;
	const begin: Statement = {
		sql: `INSERT INTO response_save (response_id, question_id, item_id, save_id, pending)
			SELECT ?1, ?2, ?3, ?5,
				CASE WHEN EXISTS (${currentAnswerWithMark} AND value IS ?4) THEN 0 ELSE 1 END
			WHERE ?5 IS NOT NULL AND EXISTS (SELECT 1 FROM response WHERE id = ?1 AND completed_at IS NULL)
			ON CONFLICT (response_id, question_id, item_id, save_id) DO UPDATE SET pending = 1
			WHERE EXISTS (${currentAnswerWithMark} AND value IS NOT ?4)`,
		params: [row.id, checked.questionId, checked.itemId, checked.value, mark],
	};
	const upsert: Statement = {
		sql: `INSERT INTO answer (response_id, question_id, item_id, value, active_ms, changes, updated_at, save_id)
			SELECT ?1, ?2, ?3, ?4, ?5, 0, ?6, ?7
			WHERE EXISTS (SELECT 1 FROM response WHERE id = ?1 AND completed_at IS NULL)
				AND ${writable(1, 2, 3, 7)}
			ON CONFLICT (response_id, question_id, item_id) DO UPDATE SET
				changes = answer.changes + (CASE WHEN answer.value IS NOT NULL AND answer.value IS NOT excluded.value THEN 1 ELSE 0 END),
				value = excluded.value,
				active_ms = answer.active_ms + excluded.active_ms,
				updated_at = excluded.updated_at,
				save_id = excluded.save_id
			WHERE (excluded.save_id IS NULL OR answer.save_id IS NOT excluded.save_id
				OR answer.value IS NOT excluded.value) AND ${writable(1, 2, 3, 7)}`,
		params: [
			row.id,
			checked.questionId,
			checked.itemId,
			checked.value,
			progress.answer.activeMs,
			now,
			mark,
		],
	};
	const place: Statement = {
		sql: `UPDATE response SET updated_at = ?2, position = COALESCE(?3, position)
			WHERE id = ?1 AND completed_at IS NULL AND ${writable(1, 4, 5, 6)}`,
		params: [row.id, now, progress.position ?? null, checked.questionId, checked.itemId, mark],
	};
	// What the answer closes goes only with the answer. A retry whose mark is already applied
	// must not take the rows back a second time, so each delete asks for the same pending save.
	const isSaved = (each: { questionId: string; itemId: string }) =>
		each.questionId === checked.questionId && each.itemId === checked.itemId;
	const taken = stale
		.filter((each) => !isSaved(each))
		.map(
			({ questionId, itemId }): Statement => ({
				sql: `DELETE FROM answer WHERE response_id = ?1 AND question_id = ?2 AND item_id = ?3
					AND EXISTS (SELECT 1 FROM response WHERE id = ?1 AND completed_at IS NULL)
					AND ${writable(1, 4, 5, 6)}`,
				params: [row.id, questionId, itemId, checked.questionId, checked.itemId, mark],
			}),
		);
	// The answer being saved can be one the flow does not ask: its own question is closed (a
	// tab left open, a second device), and since it rules another it is in its own list. Its
	// row must not stay, and it is there only once the upsert has run. So this one delete comes
	// after the upsert, under the same pending save.
	const takenBack = stale.filter(isSaved).map(
		({ questionId, itemId }): Statement => ({
			sql: `DELETE FROM answer WHERE response_id = ?1 AND question_id = ?2 AND item_id = ?3
				AND EXISTS (SELECT 1 FROM response WHERE id = ?1 AND completed_at IS NULL)
				AND ${writable(1, 2, 3, 4)}`,
			params: [row.id, questionId, itemId, mark],
		}),
	);
	const finish: Statement = {
		sql: `UPDATE response_save SET pending = 0
			WHERE response_id = ?1 AND question_id = ?2 AND item_id = ?3 AND save_id IS ?4 AND pending = 1`,
		params: [row.id, checked.questionId, checked.itemId, mark],
	};
	// Every save adds a mark, so only the newest of a response are kept, in the same write.
	const prune: Statement = {
		sql: `DELETE FROM response_save WHERE response_id = ?1 AND pending = 0 AND rowid NOT IN
			(SELECT rowid FROM response_save WHERE response_id = ?1 ORDER BY rowid DESC LIMIT ?2)`,
		params: [row.id, KEPT_MARKS],
	};
	// Together or not at all: an answer without its place would resume one step behind. The
	// place comes before the mark is cleared and old marks go, and its count is what says the
	// response was still open and this save was not already applied.
	const batch = [begin, ...taken, upsert, ...takenBack, place, finish, prune];
	const placed = (await runBatch(db, batch)).at(-3);
	if (placed === 0) {
		const applied =
			mark === null
				? undefined
				: await db
						.select({ saveId: responseSave.saveId })
						.from(responseSave)
						.where(
							and(
								eq(responseSave.responseId, row.id),
								eq(responseSave.questionId, checked.questionId),
								eq(responseSave.itemId, checked.itemId),
								eq(responseSave.saveId, mark),
							),
						)
						.get();
		if (!applied) throw new Refusal(409, "This response is complete.");
	}
}

/**
 * How many save marks a response keeps. A page sends one save at a time and sends only that one
 * again, so each open page or device needs one; this leaves room for many of them.
 */
const KEPT_MARKS = 32;

/** For each definition, the ids of the questions some other question's rule looks at. */
const ruled = new WeakMap<Definition, Set<string>>();

function ruledBy(definition: Definition): Set<string> {
	const known = ruled.get(definition);
	if (known) return known;
	const found = new Set<string>();
	for (const { question } of placesOf(definition).questions.values()) {
		if (question.showIf) for (const id of referencedQuestions(question.showIf)) found.add(id);
	}
	ruled.set(definition, found);
	return found;
}

/**
 * Marks a response complete. It is refused while a required question that is shown has no
 * answer, and names those steps. Completing twice changes nothing. Says whether the response
 * was complete already, so this call did not finish it.
 */
export async function completeResponse(
	db: Database,
	definition: Definition,
	row: ResponseRow,
	feedbackPreview?: string,
): Promise<boolean> {
	if (row.completedAt !== null) return true;
	let answerRevision = row.answerRevision;
	for (let attempt = 0; attempt < 3; attempt++) {
		// Read the revision before the answers, so a save on either side of the answer read
		// invalidates a decision made under the earlier revision.
		const answers = await readAnswers(db, row.id);
		const missing = unansweredRequired(definition, answers);
		let copy: Awaited<ReturnType<typeof completionCopy>> | undefined;
		if (missing.length === 0) {
			const now = Date.now();
			if (feedbackPreview) {
				try {
					copy = await completionCopy(db, row, answerRevision, feedbackPreview, now);
				} catch (cause) {
					if (!(cause instanceof Refusal) || cause.details.feedback !== "stale") throw cause;
					const current = await db
						.select({ completedAt: response.completedAt })
						.from(response)
						.where(and(eq(response.id, row.id), eq(response.secretSeal, row.secretSeal)))
						.get();
					if (!current) throw new Refusal(404, strings.responseApi.notFound);
					if (current.completedAt !== null) return true;
					throw cause;
				}
			}
			const unreached = reachedAnswers(definition, answers).unreached;
			const changed = await runBatch(
				db,
				completeStatements(row.id, answerRevision, unreached, now, copy),
			);
			// The last statement clears previews; the response update is the one before it.
			if (changed.at(-2)) return false;
		}

		const latest = await db
			.select({ answerRevision: response.answerRevision, completedAt: response.completedAt })
			.from(response)
			.where(and(eq(response.id, row.id), eq(response.secretSeal, row.secretSeal)))
			.get();
		if (!latest) throw new Refusal(404, strings.responseApi.notFound);
		if (latest.completedAt !== null) return true;
		if (missing.length > 0 && latest.answerRevision === answerRevision) {
			throw new Refusal(422, "Some questions that need an answer have none.", {
				missing: missing.map((step) => step.key),
			});
		}
		if (
			feedbackPreview &&
			copy &&
			latest.answerRevision === answerRevision &&
			!(await feedbackPreviewCurrent(db, row, answerRevision, copy))
		) {
			throw feedbackStale();
		}
		answerRevision = latest.answerRevision;
	}
	throw new Refusal(409, strings.responseApi.changed);
}

/**
 * Whether the person who holds a response's secret may take it back now. One that is not
 * complete, always. A complete one, when the definition it began under says "until the form
 * closes" and the form takes answers today: closing is when a study starts counting, and what
 * it has counted should not change under it. A response whose form is gone has nobody to ask.
 */
export function mayWithdraw(
	definition: Definition,
	form: Pick<Form, "state"> | undefined,
	completed: boolean,
): boolean {
	if (!completed) return true;
	return withdrawalOf(definition) === "until-closed" && form?.state === "open";
}

/** What became of a request to withdraw: done, or why not. */
export type Withdrawn = "withdrawn" | "complete" | "closed";

/**
 * Deletes a response with its answers, which is all there is of it: the times a question was
 * on screen are columns of the answers, and when it was begun and finished are columns of the
 * response. The person takes back what they gave. What the form kept apart stays: such a row
 * names no response, so there is nothing to find it by.
 *
 * The only trace is a count on the definition the response began under, one higher, so that
 * whoever runs the study can say how many withdrew. It says neither which nor when.
 *
 * `definition` is the one the response began under, and `form` the form as it is today.
 */
export async function withdrawResponse(
	db: Database,
	definition: Definition,
	row: ResponseRow,
	form: Pick<Form, "state"> | undefined,
): Promise<Withdrawn> {
	const afterCompletion = mayWithdraw(definition, form, true);
	// Everything read above was read a moment ago. A request that completes the response, or
	// one that closes the form, can arrive in between, so each statement asks again, and all of
	// them ask the same thing: they change something together or not at all.
	const changed = await runBatch(
		db,
		withdrawStatements({
			responseId: row.id,
			definitionHash: row.definitionHash,
			afterCompletion,
		}),
	);
	if (changed.at(-1)) return "withdrawn";
	return withdrawalOf(definition) === "until-complete" ? "complete" : "closed";
}

/** A random key for a row whose order of arrival must not be stored. Fits a JavaScript number. */
function randomRowId(): number {
	const [high = 0, low = 0] = crypto.getRandomValues(new Uint32Array(2));
	return (high & 0x1fffff) * 2 ** 32 + low;
}

/**
 * Stores a form's detached answers apart: with the form's id, and nothing that says which
 * response they came with or when.
 */
export async function saveDetached(
	db: Database,
	form: Form,
	incoming: Record<string, unknown>,
	save?: string,
	lease?: DetachedAuthority,
): Promise<void> {
	const known = new Map(
		detachedQuestions(form.definition).map((question) => [question.id, question]),
	);
	const values: Record<string, AnswerValue> = {};
	for (const [id, value] of Object.entries(incoming)) {
		const question = known.get(id);
		if (!question) throw new Refusal(400, "This form keeps no such answer apart.");
		if (value === null) continue;
		const parsed = v.safeParse(answerValueSchema(question), value);
		if (!parsed.success) throw new Refusal(400, "This is not an answer the question can take.");
		values[id] = parsed.output;
	}
	// Only what the form would have shown is kept: an answer to a question whose rule does not
	// hold was not asked.
	const shown = detachedQuestionsShown(form.definition, values);
	const kept: Record<string, AnswerValue> = {};
	for (const question of shown) {
		const value = ownEntry(values, question.id);
		if (isAnswered(value)) kept[question.id] = value;
	}
	if (Object.keys(kept).length === 0) throw new Refusal(400, "There is nothing to store.");
	const row = { id: randomRowId(), formId: form.definition.id, answers: stableJson(kept) };
	// The statement rechecks that the form is open and reserves the mark in the same write.
	// Examples have no form row, so only the mark is checked there.
	const statement = lease
		? keepApartLeaseStatement({ ...row, save, ...lease })
		: form.ownerId === null
			? keepApartExampleStatement({ ...row, save })
			: keepApartStatement({
					...row,
					save,
					entryMode: form.entryMode,
					entrySeal: form.entrySeal,
					entryGeneration: form.entryGeneration,
					entryExpiresAt: form.entryExpiresAt,
				});
	const [stored] = await runBatch(db, [statement]);
	if (stored) return;

	const previous = save
		? await db
				.select({ answers: detachedAnswer.answers })
				.from(detachedAnswer)
				.where(and(eq(detachedAnswer.formId, row.formId), eq(detachedAnswer.saveId, save)))
				.get()
		: undefined;
	if (!previous) throw new Refusal(404, "There is no such form.");
	if (previous.answers !== row.answers) {
		throw new Refusal(409, "This send was already used for different answers. Try again.");
	}
}
