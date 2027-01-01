import * as v from "valibot";
import type { Option, Question } from "./definition";
import { ownEntry } from "./own";
import {
	array,
	email,
	integer,
	literal,
	maxLength,
	maxValue,
	minLength,
	minValue,
	number,
	picklist,
	pipe,
	record,
	strictObject,
	string,
} from "./shape";
import { type AnswerValue, anyAnswerValueSchema } from "./values";

/** The version of the answers' shape. A breaking change to it raises this. */
export const ANSWERS_VERSION = 1;

/** The longest texts an answer may hold. Generous for a person, small for a database row. */
export const MAX_SHORT_TEXT = 500;
export const MAX_LONG_TEXT = 10_000;

/** One answer, with what was measured while it was given. */
export const answerSchema = strictObject({
	/** `null` when the question was shown and left without an answer. */
	value: v.nullable(anyAnswerValueSchema),
	/** Milliseconds the question was on screen in a visible tab, over every visit to it. */
	activeMs: pipe(integer(), minValue(0)),
	/** How often an answer already given was replaced by a different one. */
	changes: pipe(integer(), minValue(0)),
});

/**
 * A response's answers: plain data keyed by question id, and by item id first for the questions
 * of a repeat section's block. Ids are unique across a form, so the two maps never collide.
 */
export const responseAnswersSchema = strictObject({
	version: literal(ANSWERS_VERSION),
	questions: record(answerSchema),
	items: record(record(answerSchema)),
});

export type Answer = v.InferOutput<typeof answerSchema>;
export type ResponseAnswers = v.InferOutput<typeof responseAnswersSchema>;

export function emptyAnswers(): ResponseAnswers {
	return { version: ANSWERS_VERSION, questions: {}, items: {} };
}

/** The answer to a question, of an item when the question belongs to a block. */
export function getAnswer(
	answers: ResponseAnswers,
	question: string,
	item?: string,
): Answer | undefined {
	return item === undefined
		? ownEntry(answers.questions, question)
		: ownEntry(ownEntry(answers.items, item), question);
}

/** The answers with one of them set. The original is left as it was. */
export function withAnswer(
	answers: ResponseAnswers,
	question: string,
	item: string | undefined,
	answer: Answer,
): ResponseAnswers {
	if (item === undefined) {
		return { ...answers, questions: { ...answers.questions, [question]: answer } };
	}
	return {
		...answers,
		items: { ...answers.items, [item]: { ...answers.items[item], [question]: answer } },
	};
}

/**
 * Sets an answer in the object itself, for code that reads stored answers into a new one: a copy
 * for every answer would cost the square of their number.
 */
export function addAnswer(
	answers: ResponseAnswers,
	question: string,
	item: string | undefined,
	answer: Answer,
): void {
	if (item === undefined) {
		define(answers.questions, question, answer);
		return;
	}
	let block = ownEntry(answers.items, item);
	if (!block) {
		block = {};
		define(answers.items, item, block);
	}
	define(block, question, answer);
}

/** An entry of its own under any id: assigning to `__proto__` would not make one. */
function define<T>(record: Record<string, T>, key: string, value: T): void {
	Object.defineProperty(record, key, {
		value,
		writable: true,
		enumerable: true,
		configurable: true,
	});
}

function optionIds(options: Option[]): [string, ...string[]] {
	return options.map((option) => option.id) as [string, ...string[]];
}

function unique(ids: string[]): boolean {
	return new Set(ids).size === ids.length;
}

/** The options of a question that ask for a line of text. */
function specifying(options: Option[]): Set<string> {
	return new Set(options.filter((option) => option.specify).map((option) => option.id));
}

const shortText = pipe(string(), minLength("string", 1), maxLength("string", MAX_SHORT_TEXT));

/**
 * What counts as an email address. The page and the server both ask this, so that the page never
 * lets through an address the server will then refuse.
 */
export const emailSchema = pipe(email(), maxLength("string", 254));

/**
 * What an answer to this question may be. Used where an answer arrives from outside: the server
 * checks every answer it is sent with this before storing it.
 */
export function answerValueSchema(question: Question): v.GenericSchema<AnswerValue> {
	switch (question.type) {
		case "short_text":
			return shortText;
		case "long_text":
			return pipe(string(), minLength("string", 1), maxLength("string", MAX_LONG_TEXT));
		case "email":
			return emailSchema;
		case "number": {
			// In the order zod checked them, each reported on its own.
			const checks: v.PipeItem<number, number, v.BaseIssue<unknown>>[] = [];
			if (question.integer) checks.push(...integer().pipe.slice(1));
			if (question.min !== undefined) checks.push(minValue(question.min));
			if (question.max !== undefined) checks.push(maxValue(question.max));
			return pipe(number(), ...checks);
		}
		case "single_choice":
		case "dropdown": {
			const asks = specifying(question.options);
			return pipe(
				strictObject({
					option: picklist(optionIds(question.options)),
					text: v.optional(shortText),
				}),
				v.check(
					(value) => value.text === undefined || asks.has(value.option),
					"Only an option that asks for text can carry one",
				),
			);
		}
		case "multiple_choice": {
			const asks = specifying(question.options);
			const ids = array(picklist(optionIds(question.options)));
			return pipe(
				strictObject({
					options:
						question.max === undefined
							? pipe(ids, minLength("array", 1))
							: pipe(ids, minLength("array", 1), maxLength("array", question.max)),
					texts: v.optional(record(shortText)),
				}),
				v.check((value) => unique(value.options), "An option can be chosen once"),
				v.check(
					(value) =>
						Object.keys(value.texts ?? {}).every(
							(id) => asks.has(id) && value.options.includes(id),
						),
					"Only a chosen option that asks for text can carry one",
				),
			);
		}
		case "ranking":
			return pipe(
				strictObject({
					order: pipe(array(picklist(optionIds(question.options))), minLength("array", 1)),
				}),
				v.check((value) => unique(value.order), "An option can be ranked once"),
			);
		case "grid": {
			const rows = new Set(question.rows.map((row) => row.id));
			const columns = new Set(question.columns.map((column) => column.id));
			return pipe(
				strictObject({ rows: record(string()) }),
				v.check((value) => Object.keys(value.rows).length > 0, "No row is answered"),
				v.check(
					(value) =>
						Object.entries(value.rows).every(
							([row, column]) => rows.has(row) && columns.has(column),
						),
					"A row or column is not one of this question's",
				),
			);
		}
		case "fields": {
			const fields = new Set(question.fields.map((field) => field.id));
			return pipe(
				strictObject({ fields: record(shortText) }),
				v.check((value) => Object.keys(value.fields).length > 0, "No field is filled"),
				v.check(
					(value) => Object.keys(value.fields).every((id) => fields.has(id)),
					"A field is not one of this question's",
				),
			);
		}
	}
}
