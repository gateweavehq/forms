import * as v from "valibot";
import { describe, expect, it } from "vitest";
import {
	answerSchema,
	answerValueSchema,
	emailSchema,
	responseAnswersSchema,
} from "../src/answers";
import {
	definitionSchema,
	embedContextSchema,
	type Question,
	questionSchema,
} from "../src/definition";
import { shapeIssues } from "../src/shape";
import { teaForm } from "./forms";
import * as zodAnswers from "./zod-reference/answers";
import * as zodDefinition from "./zod-reference/definition";

/**
 * The move from zod to Valibot must change nothing anyone can see. Each case below is a real form
 * or answer with a few seeded random changes. Both libraries read it, and they have to agree on
 * whether it passes, on what it becomes, and on every problem: its place and its words.
 */

type Parser = {
	safeParse(input: unknown): { success: boolean; data?: unknown; error?: { issues: ZodIssue[] } };
};
type ZodIssue = { path: PropertyKey[]; message: string; code: string };

interface Seen {
	ok: boolean;
	output?: unknown;
	problems?: string[];
}

const place = (path: PropertyKey[]) => path.map(String).join(".");
const line = (path: PropertyKey[], message: string, union: boolean) =>
	`${place(path)} | ${message}${union ? " | union" : ""}`;

function byZod(schema: Parser, input: unknown): Seen {
	const read = schema.safeParse(structuredClone(input));
	if (read.success) return { ok: true, output: read.data };
	const issues = read.error?.issues ?? [];
	return {
		ok: false,
		problems: issues.map((i) => line(i.path, i.message, i.code === "invalid_union")).sort(),
	};
}

function byValibot(schema: v.GenericSchema, input: unknown): Seen {
	const read = v.safeParse(schema, structuredClone(input));
	if (read.success) return { ok: true, output: read.output };
	return {
		ok: false,
		problems: shapeIssues(read.issues)
			.map((i) => line(i.path, i.message, i.code === "invalid_union"))
			.sort(),
	};
}

/** A small seeded generator, so a failing case can be found again by its number. */
function random(seed: number) {
	let state = seed >>> 0 || 1;
	const next = () => {
		state ^= state << 13;
		state ^= state >>> 17;
		state ^= state << 5;
		return (state >>> 0) / 4_294_967_296;
	};
	return {
		next,
		pick: <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)] as T,
	};
}

const REPLACEMENTS: readonly unknown[] = Object.freeze([
	undefined,
	null,
	"",
	" ",
	"  padded  ",
	"x",
	"Tea",
	"a".repeat(65),
	"a".repeat(201),
	"a".repeat(301),
	// zod counted text in code points: an emoji is one character, though it is two UTF-16 units.
	...[64, 200, 254, 255, 300, 500].flatMap((limit) => [
		"\u{1F600}".repeat(limit),
		"\u{1F600}".repeat(limit + 1),
		`a${"\u{1F600}".repeat(limit - 1)}`,
	]),
	"\u{1F600}".repeat(10_000),
	"\u{1F600}".repeat(10_001),
	"\u{1F600}",
	"\uD83D",
	"\uDE00\uD83D".repeat(40),
	"UPPER",
	"bad id",
	"-lead",
	"ok_id-2",
	"https://example.com",
	"javascript:alert(1)",
	"mailto:a@b.co",
	"person@example.com",
	"person@example",
	"a.b@c.d.ee",
	".a@b.co",
	0,
	-1,
	1,
	2,
	1.5,
	// zod stops at a number that is not whole: no bound is checked after "expected int".
	-0.5,
	0.5,
	101.5,
	600.5,
	2 ** 53,
	-(2 ** 53),
	1e21,
	601,
	Number.POSITIVE_INFINITY,
	Number.NaN,
	2 ** 60,
	true,
	false,
	[],
	[""],
	["x"],
	[{}],
	{},
	{ option: "x" },
	{ text: "x" },
	{ type: "nope" },
	{ type: "short_text", id: "q", label: "L" },
	{ type: "questions", id: "s", questions: [] },
	{ question: "q", is: "x" },
	{ all: [] },
	{ not: { question: "q", answered: true } },
]);

type Path = (string | number)[];

function paths(value: unknown, at: Path = [], out: Path[] = []): Path[] {
	out.push(at);
	if (Array.isArray(value)) {
		for (const [i, item] of value.entries()) paths(item, [...at, i], out);
	} else if (value && typeof value === "object") {
		for (const [key, item] of Object.entries(value)) paths(item, [...at, key], out);
	}
	return out;
}

function parentOf(root: unknown, path: Path): unknown {
	let here = root as Record<string | number, unknown>;
	for (const key of path.slice(0, -1)) here = here[key] as Record<string | number, unknown>;
	return here;
}

/** One to three changes: drop a key, replace a value, add an unknown key, empty or repeat a list. */
function mutate(input: unknown, seed: number): unknown {
	const r = random(seed);
	let root = structuredClone(input);
	const count = 1 + Math.floor(r.next() * 3);
	for (let n = 0; n < count; n++) {
		const all = paths(root);
		const path = r.pick(all);
		const how = r.next();
		if (path.length === 0) {
			if (how < 0.1) root = structuredClone(r.pick(REPLACEMENTS));
			else if (root && typeof root === "object" && !Array.isArray(root))
				(root as Record<string, unknown>)[r.pick(["extra", "titel", "zzz"])] = 1;
			continue;
		}
		const parent = parentOf(root, path) as Record<string | number, unknown> | unknown[];
		const key = path.at(-1) as string | number;
		if (!parent || typeof parent !== "object") continue;
		const target = (parent as Record<string | number, unknown>)[key];
		if (how < 0.2 && !Array.isArray(parent)) {
			delete (parent as Record<string, unknown>)[key as string];
		} else if (how < 0.3 && target && typeof target === "object" && !Array.isArray(target)) {
			(target as Record<string, unknown>)[r.pick(["extra", "titel", "x2"])] = r.pick(REPLACEMENTS);
			if (r.next() < 0.3) (target as Record<string, unknown>).another = 1;
		} else if (how < 0.38 && Array.isArray(target)) {
			if (r.next() < 0.5) target.length = 0;
			else if (target.length > 0) target.push(structuredClone(target[0]));
		} else {
			(parent as Record<string | number, unknown>)[key] = structuredClone(r.pick(REPLACEMENTS));
		}
	}
	return root;
}

function compare(label: string, zod: Parser, valibot: v.GenericSchema, inputs: unknown[]) {
	const differences: string[] = [];
	let failed = 0;
	let different = 0;
	inputs.forEach((input, i) => {
		const a = byZod(zod, input);
		const b = byValibot(valibot, input);
		if (!a.ok) failed++;
		const same = JSON.stringify(a) === JSON.stringify(b);
		if (!same) different++;
		if (!same && differences.length < 12)
			differences.push(
				`${label} #${i}\n  input:   ${JSON.stringify(input)?.slice(0, 300)}\n  zod:     ${JSON.stringify(a).slice(0, 600)}\n  valibot: ${JSON.stringify(b).slice(0, 600)}`,
			);
	});
	return { differences, different, failed, total: inputs.length };
}

/** PARITY_CASES=40000 runs a longer round by hand; CI runs the default. */
const CASES = Number(process.env.PARITY_CASES ?? 4000);

function cases(base: unknown, offset: number): unknown[] {
	const out: unknown[] = [base];
	for (let i = 1; i < CASES; i++) out.push(mutate(base, offset + i));
	return out;
}

function questionsOf(form: unknown): Question[] {
	const found: Question[] = [];
	const visit = (value: unknown) => {
		if (Array.isArray(value)) for (const item of value) visit(item);
		else if (value && typeof value === "object") {
			const record = value as Record<string, unknown>;
			if (typeof record.type === "string" && typeof record.label === "string" && "id" in record)
				found.push(record as unknown as Question);
			for (const item of Object.values(record)) visit(item);
		}
	};
	visit(form);
	return found;
}

/** A plausible answer for each kind of question, which the mutations then break. */
function answerFor(question: Question): unknown {
	switch (question.type) {
		case "short_text":
		case "long_text":
			return "An answer";
		case "number":
			return question.min ?? 3;
		case "email":
			return "person@example.com";
		case "single_choice":
		case "dropdown":
			return { option: question.options[0]?.id };
		case "multiple_choice":
			return { options: question.options.slice(0, 1).map((o) => o.id) };
		case "ranking":
			return { order: question.options.map((o) => o.id) };
		case "grid":
			return { rows: { [question.rows[0]?.id ?? "r"]: question.columns[0]?.id ?? "c" } };
		case "fields":
			return { fields: { [question.fields[0]?.id ?? "f"]: "x" } };
		default:
			return null;
	}
}

describe("zod and Valibot agree", { timeout: 120_000 }, () => {
	it("on form definitions", () => {
		const result = compare(
			"definition",
			zodDefinition.definitionSchema as unknown as Parser,
			definitionSchema,
			cases(teaForm(), 0),
		);
		expect(result.failed).toBeGreaterThan(CASES / 2);
		expect(result.differences).toEqual([]);
		expect(result.different).toBe(0);
	});

	it("on every kind of question's answer", () => {
		const questions = [...questionsOf(valibotParsed(teaForm())), ...EVERY_KIND];
		const kinds = new Set(questions.map((q) => q.type));
		expect(kinds.size).toBe(10);
		const all: string[] = [];
		let count = 0;
		questions.forEach((question, n) => {
			const result = compare(
				`${question.type} ${question.id}`,
				zodAnswers.answerValueSchema(question as never) as unknown as Parser,
				answerValueSchema(question),
				cases(answerFor(question), 100_000 * (n + 1)).slice(0, 800),
			);
			for (const difference of result.differences) all.push(difference);
			count += result.different;
		});
		expect(all.slice(0, 12)).toEqual([]);
		expect(count).toBe(0);
	});

	it("on stored answers, addresses and embed contexts", () => {
		const answer = { value: { option: "a" }, activeMs: 10, changes: 1 };
		const stored = { version: 1, questions: { q: answer }, items: { i: { q: answer } } };
		const results = [
			compare(
				"answer",
				zodAnswers.answerSchema as unknown as Parser,
				answerSchema,
				cases(answer, 1e7),
			),
			compare(
				"stored",
				zodAnswers.responseAnswersSchema as unknown as Parser,
				responseAnswersSchema,
				cases(stored, 2e7),
			),
			compare(
				"email",
				zodAnswers.emailSchema as unknown as Parser,
				emailSchema,
				[...REPLACEMENTS, ...EMAILS].flatMap((x) => [x, cases(x, 3e7).slice(0, 40)]).flat(),
			),
			compare(
				"embed",
				zodDefinition.embedContextSchema as unknown as Parser,
				embedContextSchema,
				cases(
					{ product: "forms", publicVersion: "1.2", publicRoute: "/a", planCategory: "free" },
					4e7,
				),
			),
		];
		expect(results.flatMap((r) => r.differences)).toEqual([]);
		expect(results.reduce((sum, r) => sum + r.different, 0)).toBe(0);
	});
});

const EMAILS = [
	"a@b.co",
	"first.last@example.org",
	"o'brien@example.ie",
	"a+tag@example.com",
	"a..b@example.com",
	"a.@example.com",
	"a@-example.com",
	"a@example.c",
	"a@example.123",
	"ä@example.com",
	`${"a".repeat(250)}@b.co`,
	"a @example.com",
	"a@b@c.co",
];

function valibotParsed(input: unknown) {
	return v.parse(definitionSchema, input);
}

const options = [
	{ id: "a", label: "A" },
	{ id: "b", label: "B", specify: true },
	{ id: "c", label: "C" },
];

/** One question of each kind, with every limit set, beside the tea form's own. */
const EVERY_KIND = [
	{ id: "k1", label: "Short", type: "short_text" },
	{ id: "k2", label: "Long", type: "long_text" },
	{ id: "k3", label: "Whole", type: "number", min: 1, max: 9, integer: true },
	{ id: "k4", label: "Any", type: "number" },
	{ id: "k5", label: "Mail", type: "email" },
	{ id: "k6", label: "One", type: "single_choice", options },
	{ id: "k7", label: "Some", type: "multiple_choice", options, max: 2 },
	{ id: "k8", label: "List", type: "dropdown", options },
	{ id: "k9", label: "Rank", type: "ranking", options },
	{
		id: "k10",
		label: "Grid",
		type: "grid",
		rows: [{ id: "r1", label: "R1" }],
		columns: [
			{ id: "c1", label: "C1" },
			{ id: "c2", label: "C2" },
		],
	},
	{ id: "k11", label: "Fields", type: "fields", fields: [{ id: "f1", label: "F1" }] },
].map((question) => v.parse(questionSchema, question));
