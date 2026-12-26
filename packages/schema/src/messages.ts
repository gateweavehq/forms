import type * as v from "valibot";

/**
 * Problems are read by the people who write forms and by the API's clients, and they used to come
 * from zod. These give Valibot's checks the same words, so a problem reads as it did before the
 * move. `issues` below also merges what Valibot reports apart and zod reported as one.
 */

/** What zod called the type of a value it was given. */
function received(input: unknown): string {
	switch (typeof input) {
		case "number":
			if (Number.isNaN(input)) return "NaN";
			return Number.isFinite(input) ? "number" : String(input);
		case "object": {
			if (input === null) return "null";
			if (Array.isArray(input)) return "array";
			const prototype = Object.getPrototypeOf(input);
			if (prototype !== Object.prototype && "constructor" in input && input.constructor) {
				return (input.constructor as { name: string }).name;
			}
			return "object";
		}
		default:
			return typeof input;
	}
}

function primitive(value: unknown): string {
	if (typeof value === "bigint") return `${value.toString()}n`;
	if (typeof value === "string") return `"${value}"`;
	return `${value}`;
}

/** A value of the wrong type: `Invalid input: expected string, received number`. */
export const expected =
	(type: string) =>
	(issue: v.BaseIssue<unknown>): string =>
		`Invalid input: expected ${type}, received ${received(issue.input)}`;

/** One value allowed, or a few: `Invalid input: expected 1`, `Invalid option: expected one of …`. */
export const oneOf = (values: readonly unknown[]) => (): string =>
	values.length === 1
		? `Invalid input: expected ${primitive(values[0])}`
		: `Invalid option: expected one of ${values.map(primitive).join("|")}`;

type Origin = "string" | "array" | "number" | "int";
const units: Partial<Record<Origin, string>> = { string: "characters", array: "items" };

/** `Too small: expected string to have >=1 characters`, `… expected number to be >=0`. */
export const atLeast = (origin: Origin, minimum: number) => (): string => {
	const unit = units[origin];
	return unit
		? `Too small: expected ${origin} to have >=${minimum} ${unit}`
		: `Too small: expected ${origin} to be >=${minimum}`;
};

/** `Too big: expected string to have <=64 characters`, `… expected number to be <=600`. */
export const atMost = (origin: Origin, maximum: number) => (): string => {
	const unit = units[origin];
	return unit
		? `Too big: expected ${origin} to have <=${maximum} ${unit}`
		: `Too big: expected ${origin} to be <=${maximum}`;
};

/** What zod said when a string did not match a pattern it was given without a message. */
export const pattern = (regex: RegExp) => (): string =>
	`Invalid string: must match pattern ${regex}`;

export const INVALID_EMAIL = "Invalid email address";
export const INVALID_INPUT = "Invalid input";
