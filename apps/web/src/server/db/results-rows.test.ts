import { addAnswer, emptyAnswers } from "@gateweave/forms-schema";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { type FormRow, versions } from "../owner";
import { loadRecords } from "../results";
import { migratedD1 } from "./faulty-d1";
import { createDb } from "./index";
import { withOwnedForm } from "./made-up";

vi.mock("cloudflare:workers", () => ({ env: {} }));

/** What reading results costs: the rows D1 reads, with few responses and with many. */

let real: Awaited<ReturnType<typeof migratedD1>>;
const hashes = new Map<string, string>();

beforeAll(async () => {
	real = await migratedD1("results-rows");
}, 60_000);
afterAll(async () => {
	await real.dispose();
});

async function form(id: string): Promise<FormRow> {
	const made = await withOwnedForm(real.d1, id);
	hashes.set(id, made.form.hash);
	return { id, state: "open", definitionHash: made.form.hash } as FormRow;
}

/** Responses `from` to `to` of a form, each with `each` answers. */
async function respond(id: string, from: number, to: number, each: number) {
	const numbers = (first: number, last: number) =>
		`SELECT ${first} AS i UNION ALL SELECT i + 1 FROM n WHERE i < ${last}`;
	await real.d1
		.prepare(
			`WITH RECURSIVE n(i) AS (${numbers(from, to)})
			INSERT INTO response (id, form_id, definition_hash, answers_version, secret_seal, device, created_at, updated_at)
			SELECT printf('%s-%06d', ?1, i), ?1, ?2, 1, 'seal', 'desk', i, i FROM n`,
		)
		.bind(id, hashes.get(id))
		.run();
	await real.d1
		.prepare(
			`WITH RECURSIVE n(i) AS (${numbers(1, each)})
			INSERT INTO answer (response_id, question_id, item_id, value, updated_at)
			SELECT response.id, printf('q%04d', n.i), '', '1', 1 FROM response, n
			WHERE response.form_id = ?1 AND response.created_at BETWEEN ?2 AND ?3`,
		)
		.bind(id, from, to)
		.run();
}

/** Runs the reading, then each of its statements again to count the rows D1 read for it. */
async function rowsRead<Result>(read: (db: ReturnType<typeof createDb>) => Promise<Result>) {
	const sent: { sql: string; params: unknown[] }[] = [];
	const watched = new Proxy(real.d1, {
		get(target, key) {
			if (key === "prepare") {
				return (sql: string) => {
					const statement = target.prepare(sql);
					return new Proxy(statement, {
						get(prepared, name) {
							if (name === "bind") {
								return (...params: unknown[]) => {
									sent.push({ sql, params });
									return prepared.bind(...params);
								};
							}
							const value = Reflect.get(prepared, name);
							return typeof value === "function" ? value.bind(prepared) : value;
						},
					});
				};
			}
			const value = Reflect.get(target, key);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
	const result = await read(createDb(watched));
	let rows = 0;
	for (const { sql, params } of sent) {
		const again = await real.d1
			.prepare(sql)
			.bind(...params)
			.all();
		rows += again.meta.rows_read;
	}
	return { result, rows };
}

describe("reading results", () => {
	it("counts a form's versions without reading other forms' responses", async () => {
		const row = await form("counted");
		await respond("counted", 1, 5, 0);
		await form("neighbour");
		await respond("neighbour", 1, 10, 0);
		const few = await rowsRead((db) => versions(db, row));
		await respond("neighbour", 11, 2000, 0);
		const many = await rowsRead((db) => versions(db, row));
		expect(many.result).toEqual(few.result);
		expect(many.result[0]?.started).toBe(5);
		expect(many.rows).toBe(few.rows);
	});

	it("reads each answer once, however many pages they take", async () => {
		const row = await form("long");
		const perAnswer = async (responses: number) => {
			const { result, rows } = await rowsRead((db) => loadRecords(db, row, row.definitionHash));
			expect(result).toHaveLength(responses);
			expect(result.map(({ createdAt }) => createdAt)).toEqual(
				Array.from({ length: responses }, (_, index) => index + 1),
			);
			for (const record of result) expect(Object.keys(record.answers.questions)).toHaveLength(100);
			return rows / (responses * 100);
		};
		await respond("long", 1, 100, 100); // 10,000 answers: one page
		const onePage = await perAnswer(100);
		await respond("long", 101, 900, 100); // 90,000 answers: five pages
		expect(await perAnswer(900)).toBeLessThan(onePage * 1.2);
	}, 60_000);

	it("builds a response's answers in place, under any id", () => {
		const answers = emptyAnswers();
		const { questions } = answers;
		const given = { value: "yes", activeMs: 1, changes: 0 };
		addAnswer(answers, "drink", undefined, given);
		addAnswer(answers, "__proto__", undefined, given);
		addAnswer(answers, "drink", "constructor", given);
		addAnswer(answers, "why", "constructor", given);
		expect(answers.questions).toBe(questions);
		expect(Object.keys(answers.questions)).toEqual(["drink", "__proto__"]);
		expect(Object.getPrototypeOf(answers.questions)).toBe(Object.prototype);
		expect(Object.hasOwn(answers.items, "constructor")).toBe(true);
		expect(Object.keys(answers.items.constructor ?? {})).toEqual(["drink", "why"]);
	});
});
