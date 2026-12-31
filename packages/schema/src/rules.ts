import * as v from "valibot";
import { ownEntry } from "./own";
import {
	array,
	boolean,
	filled,
	minLength,
	number,
	pipe,
	strictObject,
	string,
	union,
} from "./shape";
import {
	type AnswerValue,
	isAnswered,
	isChoice,
	isChoices,
	isFields,
	isGrid,
	isRanking,
} from "./values";

/**
 * When a question is shown. A condition looks at one earlier answer, or combines conditions:
 *
 * - `{ question, is }`: the answer is that option (or that text or number). With `row`, the
 *   answer of that row of a grid.
 * - `{ question, isNot }`: anything else, a missing answer included.
 * - `{ question, includes }`: that option is among the chosen ones.
 * - `{ question, answered }`: there is an answer (`true`) or none (`false`).
 * - `{ all }`, `{ any }`, `{ not }`.
 *
 * Inside a repeat section's block, `question` means the same item's answer to it.
 */
export type Condition =
	| { question: string; row?: string | undefined; is: string | number }
	| { question: string; row?: string | undefined; isNot: string | number }
	| { question: string; includes: string }
	| { question: string; answered: boolean }
	| { all: Condition[] }
	| { any: Condition[] }
	| { not: Condition };

const reference = filled();
const comparable = union([string(), number()]);

export const conditionSchema: v.GenericSchema<Condition> = v.lazy(() =>
	union([
		strictObject({ question: reference, row: v.optional(reference), is: comparable }),
		strictObject({ question: reference, row: v.optional(reference), isNot: comparable }),
		strictObject({ question: reference, includes: filled() }),
		strictObject({ question: reference, answered: boolean() }),
		strictObject({ all: pipe(array(conditionSchema), minLength("array", 1)) }),
		strictObject({ any: pipe(array(conditionSchema), minLength("array", 1)) }),
		strictObject({ not: conditionSchema }),
	]),
);

/** The ids of the questions a condition looks at, with repeats. */
export function referencedQuestions(condition: Condition): string[] {
	if ("all" in condition) return condition.all.flatMap(referencedQuestions);
	if ("any" in condition) return condition.any.flatMap(referencedQuestions);
	if ("not" in condition) return referencedQuestions(condition.not);
	return [condition.question];
}

/** Every condition that looks at one answer, with the combining ones taken apart. */
export function leafConditions(
	condition: Condition,
): Array<Extract<Condition, { question: string }>> {
	if ("all" in condition) return condition.all.flatMap(leafConditions);
	if ("any" in condition) return condition.any.flatMap(leafConditions);
	if ("not" in condition) return leafConditions(condition.not);
	return [condition];
}

function equals(value: AnswerValue | undefined, row: string | undefined, to: string | number) {
	if (!isAnswered(value)) return false;
	if (typeof value === "string" || typeof value === "number") return value === to;
	if (isChoice(value)) return value.option === to;
	if (isGrid(value)) return row !== undefined && ownEntry(value.rows, row) === to;
	if (isFields(value)) return row !== undefined && ownEntry(value.fields, row) === to;
	return false;
}

function includes(value: AnswerValue | undefined, option: string): boolean {
	if (!isAnswered(value)) return false;
	if (isChoices(value)) return value.options.includes(option);
	if (isRanking(value)) return value.order.includes(option);
	if (isChoice(value)) return value.option === option;
	return false;
}

/**
 * Whether a condition holds. `answerOf` gives the answer a question has right now, or nothing
 * when it has none or is not shown: a hidden question's old answer must not keep later
 * questions open.
 */
export function holds(
	condition: Condition,
	answerOf: (question: string) => AnswerValue | undefined,
): boolean {
	if ("all" in condition) return condition.all.every((part) => holds(part, answerOf));
	if ("any" in condition) return condition.any.some((part) => holds(part, answerOf));
	if ("not" in condition) return !holds(condition.not, answerOf);
	const value = answerOf(condition.question);
	if ("is" in condition) return equals(value, condition.row, condition.is);
	if ("isNot" in condition) return !equals(value, condition.row, condition.isNot);
	if ("includes" in condition) return includes(value, condition.includes);
	return isAnswered(value) === condition.answered;
}
