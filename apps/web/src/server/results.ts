import {
	activeMsOf,
	applyFilter,
	type Device,
	filterQuestions,
	type ResponseRecord,
	reached,
} from "@gateweave/forms-results";
import {
	type AnswerValue,
	addAnswer,
	type Definition,
	detachedQuestions,
	emptyAnswers,
	type Question,
	type ResponseAnswers,
} from "@gateweave/forms-schema";
import { and, eq, isNotNull } from "drizzle-orm";
import { type Database, readRows, runBatch } from "./db";
import { definition as definitions, detachedAnswer, response } from "./db/schema";
import { readStored } from "./forms";
import { definitionOfVersion, type FormRow } from "./owner";

/**
 * Reading a form's responses for its owner. Everything here takes the form's row, which only
 * `ownedForm` gives out: there is no way to ask for results by a form's id alone.
 */

/** How many answers one query reads. A form with long sections has hundreds per response. */
const PAGE = 20_000;

interface AnswerRow {
	response_id: string;
	question_id: string;
	item_id: string;
	value: string | null;
	active_ms: number;
	changes: number;
}

/**
 * The version of a form the results are asked for: the one named, when the form has had it, and
 * otherwise the one new responses start under.
 */
export async function versionOf(
	db: Database,
	row: FormRow,
	asked: string | undefined,
): Promise<{ hash: string; definition: Definition }> {
	if (asked && asked !== row.definitionHash) {
		const found = await definitionOfVersion(db, row, asked);
		if (found) return { hash: asked, definition: found };
	}
	const current = await definitionOfVersion(db, row, row.definitionHash);
	if (!current) throw new Error("A form's definition is missing");
	return { hash: row.definitionHash, definition: current };
}

/** Writes a row into the answers it was given, which only this reading holds. */
function add(answers: ResponseAnswers, row: AnswerRow): ResponseAnswers {
	addAnswer(answers, row.question_id, row.item_id === "" ? undefined : row.item_id, {
		value: row.value === null ? null : (JSON.parse(row.value) as AnswerValue),
		activeMs: row.active_ms,
		changes: row.changes,
	});
	return answers;
}

/**
 * Every response to one version of a form, oldest first, with its answers. The numbers of one
 * version are never mixed with another's: the same question id can mean something else there.
 */
export async function loadRecords(
	db: Database,
	row: FormRow,
	hash: string,
	{ completedOnly = false }: { completedOnly?: boolean } = {},
): Promise<ResponseRecord[]> {
	const rows = await db
		.select()
		.from(response)
		.where(
			and(
				eq(response.formId, row.id),
				eq(response.definitionHash, hash),
				...(completedOnly ? [isNotNull(response.completedAt)] : []),
			),
		)
		.orderBy(response.createdAt, response.id)
		.all();
	const answers = new Map<string, ResponseAnswers>(rows.map(({ id }) => [id, emptyAnswers()]));

	// Read in pages, each beginning after the last row of the one before, in the order of the
	// answers' primary key. The response's id bounds the index too, so that a page starts where
	// the one before ended and needs no sorting.
	let after: [string, string, string] = ["", "", ""];
	for (;;) {
		const results = await readRows<AnswerRow>(db, {
			sql: `SELECT answer.response_id, answer.question_id, answer.item_id, answer.value,
					answer.active_ms, answer.changes
				FROM response JOIN answer ON answer.response_id = response.id
				WHERE response.form_id = ?1 AND response.definition_hash = ?2
					${completedOnly ? "AND response.completed_at IS NOT NULL" : ""}
					AND response.id >= ?3
					AND (answer.response_id, answer.question_id, answer.item_id) > (?3, ?4, ?5)
				ORDER BY response.id, answer.question_id, answer.item_id
				LIMIT ?6`,
			params: [row.id, hash, ...after, PAGE],
		});
		for (const found of results) {
			const own = answers.get(found.response_id);
			if (own) add(own, found);
		}
		const last = results.at(-1);
		if (!last || results.length < PAGE) break;
		after = [last.response_id, last.question_id, last.item_id];
	}

	return rows.map((found) => ({
		id: found.id,
		device: found.device,
		createdAt: found.createdAt,
		completedAt: found.completedAt,
		position: found.position,
		answers: answers.get(found.id) ?? emptyAnswers(),
	}));
}

/**
 * The records `loadRecords` gives, in the same order, as they are read: an export of any size
 * holds one read in memory, and its first lines leave before the last response is read. One
 * read takes `size` rows, a response's and its answers' together, so that the export asks the
 * database no more often than reading all at once does.
 */
export async function* recordPages(
	db: Database,
	row: FormRow,
	hash: string,
	size = PAGE,
): AsyncGenerator<ResponseRecord[], void, void> {
	let after: [number, string, string, string] = [-1, "", "", ""];
	/** The last response read, whose answers may go on in the next read. */
	let open: ResponseRecord | undefined;
	for (;;) {
		const results = await readRows<JoinedRow>(db, {
			sql: `SELECT response.id, response.device, response.created_at, response.completed_at,
					response.position, answer.response_id, answer.question_id, answer.item_id,
					answer.value, answer.active_ms, answer.changes
				FROM response LEFT JOIN answer ON answer.response_id = response.id
				WHERE response.form_id = ?1 AND response.definition_hash = ?2
					AND (response.created_at, response.id) >= (?3, ?4)
					AND ((response.created_at, response.id) > (?3, ?4)
						OR (answer.question_id, answer.item_id) > (?5, ?6))
				ORDER BY response.created_at, response.id, answer.question_id, answer.item_id
				LIMIT ?7`,
			params: [row.id, hash, ...after, size],
		});
		const done: ResponseRecord[] = [];
		for (const found of results) {
			if (open?.id !== found.id) {
				if (open) done.push(open);
				open = recordOf(found, emptyAnswers());
			}
			if (found.response_id !== null) add(open.answers, found);
		}
		const end = results.at(-1);
		const last = !end || results.length < size;
		if (last && open) done.push(open);
		if (done.length > 0) yield done;
		if (last) return;
		after = [end.created_at, end.id, end.question_id ?? "", end.item_id ?? ""];
	}
}

/** Responses one owner's list reads at once. */
export const RESPONSES_PER_PAGE = 50;

export interface ResponsesFilter {
	device?: Device | undefined;
	question?: string | undefined;
	option?: string | undefined;
}

export interface ResponseCursor {
	createdAt: number;
	id: string;
}

/** The cursor as one search-param value. Ids are base64url, so the first dot is the only one. */
export function encodeCursor(cursor: ResponseCursor): string {
	return `${cursor.createdAt}.${cursor.id}`;
}

/** A cursor that does not parse is left out by the search schema before this; undefined is first page. */
export function decodeCursor(text: string | undefined): ResponseCursor | undefined {
	if (!text) return undefined;
	const dot = text.indexOf(".");
	const createdAt = Number(text.slice(0, dot));
	const id = text.slice(dot + 1);
	if (!Number.isSafeInteger(createdAt) || createdAt < 0) return undefined;
	if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return undefined;
	return { createdAt, id };
}

interface ResponseHead {
	id: string;
	device: Device;
	created_at: number;
	completed_at: number | null;
	position: string | null;
}

/** A response with one of its answers, or with none: then the answer's columns are null. */
type JoinedRow = ResponseHead & (AnswerRow | { [Column in keyof AnswerRow]: null });

interface Where {
	sql: string;
	params: Array<string | number | null>;
}

/**
 * The response-list filter as SQL. The answer half is a plain question outside the repeat
 * sections, so item_id is the empty string; both it and the JSON path are bound, never written.
 */
function responseWhere(row: FormRow, hash: string, filter: ResponsesFilter): Where {
	const where = ["response.form_id = ?1", "response.definition_hash = ?2"];
	const params: Array<string | number | null> = [row.id, hash];
	if (filter.device !== undefined) {
		params.push(filter.device);
		where.push(`response.device = ?${params.length}`);
	}
	if (filter.question !== undefined && filter.option !== undefined) {
		params.push(filter.question, "", "$.option", filter.option);
		const at = params.length - 3;
		where.push(
			`EXISTS (SELECT 1 FROM answer WHERE answer.response_id = response.id
				AND answer.question_id = ?${at} AND answer.item_id = ?${at + 1}
				AND json_extract(answer.value, ?${at + 2}) = ?${at + 3})`,
		);
	}
	return { sql: where.join(" AND "), params };
}

/** How many responses match the SQL predicate, including stored choice candidates. */
export async function countResponses(
	db: Database,
	row: FormRow,
	hash: string,
	filter: ResponsesFilter = {},
): Promise<number> {
	const where = responseWhere(row, hash, filter);
	const rows = await readRows<{ count: number }>(db, {
		sql: `SELECT count(*) AS count FROM response WHERE ${where.sql}`,
		params: where.params,
	});
	return rows[0]?.count ?? 0;
}

const BIND_BATCH = 90;
// Each batch needs two D1 reads. Leave room in the Free plan's 50-query allowance for
// the request's authentication, form lookup, counts and one timing batch.
const CHOICE_BATCHES = 16;

async function answersOfResponses(
	db: Database,
	ids: readonly string[],
): Promise<Map<string, ResponseAnswers>> {
	const answers = new Map<string, ResponseAnswers>(ids.map((id) => [id, emptyAnswers()]));
	// D1 accepts at most 100 bound parameters in one statement. Batches stay below that while
	// keeping only the responses currently being evaluated in memory.
	for (let start = 0; start < ids.length; start += BIND_BATCH) {
		const batch = ids.slice(start, start + BIND_BATCH);
		if (batch.length === 0) break;
		const places = batch.map((_, index) => `?${index + 1}`).join(", ");
		const results = await readRows<AnswerRow>(db, {
			sql: `SELECT response_id, question_id, item_id, value, active_ms, changes
				FROM answer WHERE response_id IN (${places})
				ORDER BY response_id, question_id, item_id`,
			params: [...batch],
		});
		for (const found of results) {
			const own = answers.get(found.response_id);
			if (own) add(own, found);
		}
	}
	return answers;
}

function recordOf(found: ResponseHead, answers: ResponseAnswers): ResponseRecord {
	return {
		id: found.id,
		device: found.device,
		createdAt: found.created_at,
		completedAt: found.completed_at,
		position: found.position,
		answers,
	};
}

function recordsOf(heads: ResponseHead[], answers: Map<string, ResponseAnswers>): ResponseRecord[] {
	return heads.map((found) => recordOf(found, answers.get(found.id) ?? emptyAnswers()));
}

function choiceQuestion(definition: Definition, filter: ResponsesFilter) {
	return filter.question !== undefined && filter.option !== undefined
		? filterQuestions(definition).find(({ id }) => id === filter.question)
		: undefined;
}

function beforeCursor(
	record: { createdAt: number; id: string },
	cursor: ResponseCursor | undefined,
): boolean {
	return (
		!cursor ||
		record.createdAt < cursor.createdAt ||
		(record.createdAt === cursor.createdAt && record.id < cursor.id)
	);
}

/**
 * A conditional question's stored answer may have been taken back. Evaluate it through the
 * form's flow. Small sets get an exact count. For a larger set, continue the scan at the
 * supplied cursor and stop after finding a page or using this request's batch budget.
 */
async function scanChoiceResponses(
	db: Database,
	row: FormRow,
	hash: string,
	filter: ResponsesFilter,
	cursorText: string | undefined,
	definition: Definition,
): Promise<{ counted: number | null; records: ResponseRecord[]; nextCursor: string | null }> {
	const where = responseWhere(row, hash, filter);
	const cursor = decodeCursor(cursorText);
	const capacity = BIND_BATCH * CHOICE_BATCHES;
	const [size] = await readRows<{ count: number }>(db, {
		sql: `SELECT count(*) AS count FROM (
			SELECT 1 FROM response WHERE ${where.sql} LIMIT ?${where.params.length + 1}
		)`,
		params: [...where.params, capacity + 1],
	});
	const canCount = (size?.count ?? 0) <= capacity;
	let counted = 0;
	const selected: ResponseRecord[] = [];
	let scanCursor = canCount ? undefined : cursor;
	let more = false;
	for (let batch = 0; batch < CHOICE_BATCHES; batch++) {
		const params = [...where.params];
		let paging = "";
		if (scanCursor) {
			params.push(scanCursor.createdAt, scanCursor.id);
			paging = ` AND (response.created_at, response.id) < (?${params.length - 1}, ?${params.length})`;
		}
		params.push(BIND_BATCH + 1);
		const candidates = await readRows<ResponseHead>(db, {
			sql: `SELECT response.id, response.device, response.created_at, response.completed_at, response.position
				FROM response WHERE ${where.sql}${paging}
				ORDER BY response.created_at desc, response.id desc
				LIMIT ?${params.length}`,
			params,
		});
		more = candidates.length > BIND_BATCH;
		const heads = candidates.slice(0, BIND_BATCH);
		const last = heads.at(-1);
		if (!last) break;
		scanCursor = { createdAt: last.created_at, id: last.id };
		const answers = await answersOfResponses(
			db,
			heads.map(({ id }) => id),
		);
		const matched = applyFilter(definition, recordsOf(heads, answers), filter);
		counted += matched.length;
		for (const record of matched) {
			if (beforeCursor(record, cursor) && selected.length < RESPONSES_PER_PAGE + 1) {
				selected.push(record);
			}
		}
		if (!more || (!canCount && selected.length > RESPONSES_PER_PAGE)) break;
	}
	const page = selected.slice(0, RESPONSES_PER_PAGE);
	const last = selected.length > RESPONSES_PER_PAGE ? page.at(-1) : undefined;
	const next = last ?? (more && scanCursor && beforeCursor(scanCursor, cursor) ? scanCursor : null);
	return {
		counted: canCount && !more ? counted : null,
		records: page,
		nextCursor: next ? encodeCursor(next) : null,
	};
}

/** One page and its exact count when it can be calculated within the request's budget. */
export async function loadCountedResponsePage(
	db: Database,
	row: FormRow,
	hash: string,
	filter: ResponsesFilter,
	cursorText: string | undefined,
	definition: Definition,
	sharedCount?: Promise<number>,
): Promise<{ counted: number | null; records: ResponseRecord[]; nextCursor: string | null }> {
	const question = choiceQuestion(definition, filter);
	if (question?.showIf) {
		return scanChoiceResponses(db, row, hash, filter, cursorText, definition);
	}
	// A choice outside a repeat section with no condition is always in the flow.
	const effective = question ? filter : { device: filter.device };
	// Without device or choice the count is the version's whole count, which the caller
	// may already be waiting for: count once, not twice.
	const reuse = sharedCount !== undefined && !question && filter.device === undefined;
	const [counted, page] = await Promise.all([
		reuse ? sharedCount : countResponses(db, row, hash, effective),
		loadResponsePage(db, row, hash, effective, cursorText),
	]);
	return { counted, ...page };
}

/**
 * One newest-first page of responses, with only those responses' answers hydrated. The cursor
 * is the last row of the page before it, so rows written meanwhile cannot shift the page.
 */
async function loadResponsePage(
	db: Database,
	row: FormRow,
	hash: string,
	filter: ResponsesFilter,
	cursorText: string | undefined,
): Promise<{ records: ResponseRecord[]; nextCursor: string | null }> {
	const where = responseWhere(row, hash, filter);
	const params = [...where.params];
	const cursor = decodeCursor(cursorText);
	let paging = "";
	if (cursor) {
		params.push(cursor.createdAt, cursor.id);
		paging = ` AND (response.created_at, response.id) < (?${params.length - 1}, ?${params.length})`;
	}
	params.push(RESPONSES_PER_PAGE + 1);
	const heads = await readRows<ResponseHead>(db, {
		sql: `SELECT response.id, response.device, response.created_at, response.completed_at, response.position
			FROM response WHERE ${where.sql}${paging}
			ORDER BY response.created_at desc, response.id desc
			LIMIT ?${params.length}`,
		params,
	});
	const page = heads.slice(0, RESPONSES_PER_PAGE);
	const answers = await answersOfResponses(
		db,
		page.map(({ id }) => id),
	);
	const records = recordsOf(page, answers);
	const last = page.at(-1);
	return {
		records,
		nextCursor:
			heads.length > RESPONSES_PER_PAGE && last
				? encodeCursor({ createdAt: last.created_at, id: last.id })
				: null,
	};
}

/**
 * The median active time of completed responses through the same reached-answer semantics as
 * every other result. A stored answer whose branch the response does not reach never counts.
 */
async function backfillReachedActiveMs(
	db: Database,
	row: FormRow,
	hash: string,
	definition: Definition,
): Promise<void> {
	// One batch per page request, using answers that can no longer change after completion.
	const heads = await readRows<ResponseHead>(db, {
		sql: `SELECT response.id, response.device, response.created_at, response.completed_at, response.position
				FROM response
				WHERE response.form_id = ?1 AND response.definition_hash = ?2
					AND response.completed_at IS NOT NULL AND response.reached_active_ms IS NULL
				ORDER BY response.created_at, response.id
				LIMIT ?3`,
		params: [row.id, hash, BIND_BATCH],
	});
	if (heads.length === 0) return;
	const answers = await answersOfResponses(
		db,
		heads.map(({ id }) => id),
	);
	await runBatch(
		db,
		recordsOf(heads, answers).map((record) => ({
			sql: `UPDATE response SET reached_active_ms = ?2
					WHERE id = ?1 AND reached_active_ms IS NULL`,
			params: [record.id, activeMsOf(reached(definition, record))],
		})),
	);
}

/**
 * The median active time of completed responses through the same reached-answer semantics as
 * every other result. Missing per-response summaries are prepared one batch at a time from
 * completed answers. An incomplete summary must not label a response as fast.
 */
export async function medianActiveMs(
	db: Database,
	row: FormRow,
	hash: string,
	definition: Definition,
): Promise<{ value: number | null; pending: boolean }> {
	await backfillReachedActiveMs(db, row, hash, definition);
	// A completion or withdrawal can change the set between separate count and median reads.
	// Read both from one snapshot. Twice the middle rank lies between the count and count + 2.
	const [timing] = await readRows<{
		sample_count: number;
		prepared_count: number;
		active_ms: number | null;
	}>(db, {
		sql: `WITH timing_counts AS (
			SELECT count(*) AS sample_count, count(reached_active_ms) AS prepared_count
			FROM response
			WHERE form_id = ?1 AND definition_hash = ?2 AND completed_at IS NOT NULL
		)
		SELECT sample_count, prepared_count,
			CASE WHEN sample_count = prepared_count AND sample_count > 0 THEN (
				SELECT avg(reached_active_ms)
				FROM (
					SELECT reached_active_ms,
						row_number() OVER (ORDER BY reached_active_ms) AS sample_rank
					FROM response
					WHERE form_id = ?1 AND definition_hash = ?2 AND completed_at IS NOT NULL
						AND reached_active_ms IS NOT NULL
				)
				WHERE sample_rank + sample_rank >= timing_counts.sample_count
					AND sample_rank + sample_rank <= timing_counts.sample_count + ?3
			) ELSE NULL END AS active_ms
		FROM timing_counts`,
		params: [row.id, hash, 2],
	});
	return {
		value: timing?.active_ms ?? null,
		pending: timing?.sample_count !== timing?.prepared_count,
	};
}

/** One response of this form with its answers and the definition it was given to, or nothing. */
export async function loadRecord(
	db: Database,
	row: FormRow,
	responseId: string,
): Promise<{ record: ResponseRecord; definition: Definition; hash: string } | undefined> {
	const found = await db
		.select()
		.from(response)
		.where(and(eq(response.id, responseId), eq(response.formId, row.id)))
		.get();
	if (!found) return undefined;
	const stored = await db
		.select({ json: definitions.json })
		.from(definitions)
		.where(eq(definitions.hash, found.definitionHash))
		.get();
	if (!stored) throw new Error("A response's definition is missing");
	const results = await readRows<AnswerRow>(db, {
		sql: `SELECT response_id, question_id, item_id, value, active_ms, changes
			FROM answer WHERE response_id = ?1`,
		params: [found.id],
	});
	return {
		record: {
			id: found.id,
			device: found.device,
			createdAt: found.createdAt,
			completedAt: found.completedAt,
			position: found.position,
			answers: results.reduce(add, emptyAnswers()),
		},
		definition: readStored(found.definitionHash, stored.json),
		hash: found.definitionHash,
	};
}

/** A form shows what it keeps apart only when it holds at least this many rows. */
export const DETACHED_MIN = 5;

/**
 * What a form keeps apart, or why it is not shown yet.
 *
 * - `open`: the form still takes answers. A row that appears here moments after a response
 *   was completed belongs to that response, whatever the row itself leaves out.
 * - `few`: closed, with fewer rows than `DETACHED_MIN`. Among so few, counting pairs them.
 * - `shown`: closed, with enough.
 */
export type Detached =
	| { state: "open" }
	| { state: "few"; needed: number }
	| { state: "shown"; questions: Question[]; rows: Array<Record<string, unknown>> };

/** A list in an order drawn anew, each order as likely as any other. */
function shuffled<Entry>(list: Entry[]): Entry[] {
	const result = [...list];
	for (let last = result.length - 1; last > 0; last--) {
		// Drawn again when it falls in the uneven end of the range, so that no place is likelier.
		const span = last + 1;
		const limit = Math.floor(2 ** 32 / span) * span;
		let drawn: number;
		do {
			drawn = crypto.getRandomValues(new Uint32Array(1))[0] ?? 0;
		} while (drawn >= limit);
		const other = drawn % span;
		const kept = result[last] as Entry;
		result[last] = result[other] as Entry;
		result[other] = kept;
	}
	return result;
}

/**
 * One stored row of answers kept apart. A question whose id is `constructor` and was left open was
 * once written as `"constructor":undefined`, which is not JSON; such a member is left out. Inside a
 * string a quote is escaped, so the pattern cannot match an answer's text.
 */
export function keptApart(text: string): Record<string, unknown> {
	const readable = text.replace(/"constructor":undefined,?/g, "").replace(/,\}$/, "}");
	return JSON.parse(readable) as Record<string, unknown>;
}

/**
 * The answers a form keeps apart, with the questions they answer, for its owner.
 *
 * The owner sees responses arrive with their times, so a list that grew in step with them
 * would pair each row with a response. It is therefore given only once the form is closed and
 * holds enough rows, and in an order drawn anew on every read: not the order of arrival, which
 * is not stored, and not one fixed order either, in which a row added after reopening the form
 * would stand out by its place.
 *
 * The questions are those of every version the form has had, since a row does not say which it
 * was given to.
 */
export async function loadDetached(db: Database, row: FormRow): Promise<Detached> {
	if (row.state !== "closed") return { state: "open" };
	const stored = await db
		.select({ hash: definitions.hash, json: definitions.json })
		.from(definitions)
		.where(eq(definitions.formId, row.id))
		.all();
	const rows = await db
		.select({ answers: detachedAnswer.answers })
		.from(detachedAnswer)
		.where(eq(detachedAnswer.formId, row.id))
		.all();
	if (rows.length < DETACHED_MIN) return { state: "few", needed: DETACHED_MIN - rows.length };
	const questions = new Map<string, Question>();
	// The current wording first, so that it is the one shown for a question every version has.
	for (const { hash, json } of stored.sort(
		(a, b) => Number(b.hash === row.definitionHash) - Number(a.hash === row.definitionHash),
	)) {
		for (const question of detachedQuestions(readStored(hash, json))) {
			if (!questions.has(question.id)) questions.set(question.id, question);
		}
	}
	return {
		state: "shown",
		questions: [...questions.values()],
		rows: shuffled(rows).map(({ answers }) => keptApart(answers)),
	};
}
