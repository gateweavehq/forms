import * as v from "valibot";
import {
	atLeast,
	atMost,
	expected,
	INVALID_EMAIL,
	INVALID_INPUT,
	oneOf,
	pattern,
} from "./messages";

/**
 * The few shapes this package builds, on Valibot, each with the words zod used for it (see
 * messages.ts). Valibot keeps the browser bundle small; the words keep every problem a person
 * or an API client reads the same as before.
 */

export const string = () => v.string(expected("string"));
export const boolean = () => v.boolean(expected("boolean"));

/**
 * zod's numbers are finite, and that is part of the type: `Infinity` and `NaN` are "expected
 * number, received Infinity", and no limit is checked after it.
 */
export const number = () =>
	v.custom<number>(
		(input) => typeof input === "number" && Number.isFinite(input),
		expected("number"),
	);

/**
 * zod's `.int()`: a whole number within the safe range, which zod named "int". zod stops at a number
 * that is not whole, so 101.5 under `max(100)` is "expected int" alone. Valibot's pipe goes on after a
 * failed check but stops before a transformation, so a transformation that changes nothing comes
 * straight after the whole-number check. The range checks after it go on, as zod's did.
 */
export const integer = () =>
	v.pipe(
		number(),
		v.integer(expected("int")),
		v.transform((whole: number) => whole),
		v.minValue(Number.MIN_SAFE_INTEGER, atLeast("int", Number.MIN_SAFE_INTEGER)),
		v.maxValue(Number.MAX_SAFE_INTEGER, atMost("int", Number.MAX_SAFE_INTEGER)),
	);

/** zod named the kind of value whose length it measured, whatever the schema expected. */
const lengthOf = (input: unknown) => (typeof input === "string" ? "string" : "array");

type Lengthable = string | unknown[];
type Words = (issue: v.BaseIssue<unknown>) => string;
type LengthDataset<T> = v.OutputDataset<T, v.BaseIssue<unknown>>;

/**
 * zod counted a text's length in code points, so an emoji is one character, and a list's in items;
 * Valibot's `minLength` and `maxLength` count UTF-16 units, so one emoji is two. The action keeps
 * Valibot's `type`, which `pipe` looks for, and measures text with `minCodePoints` or
 * `maxCodePoints`, which count as zod did: a valid surrogate pair is one, a lone surrogate one.
 */
function measured<T extends Lengthable, A extends { "~run": (...args: never[]) => unknown }>(
	items: A,
	text: v.GenericValidation<string>,
): A {
	return {
		...items,
		"~run"(dataset: LengthDataset<T>, config: v.Config<v.BaseIssue<unknown>>) {
			if (typeof dataset.value === "string") {
				return text["~run"](dataset as unknown as LengthDataset<string>, config);
			}
			return (items as unknown as v.GenericValidation<T>)["~run"](dataset, config);
		},
	};
}

export const minLength = <T extends Lengthable>(_origin: "string" | "array", n: number) => {
	const words: Words = (issue) => atLeast(lengthOf(issue.input), n)();
	return measured<T, v.MinLengthAction<T, number, Words>>(
		v.minLength<T, number, Words>(n, words),
		v.minCodePoints<string, number, Words>(n, words),
	);
};
export const maxLength = <T extends Lengthable>(_origin: "string" | "array", n: number) => {
	const words: Words = (issue) => atMost(lengthOf(issue.input), n)();
	return measured<T, v.MaxLengthAction<T, number, Words>>(
		v.maxLength<T, number, Words>(n, words),
		v.maxCodePoints<string, number, Words>(n, words),
	);
};
export const minValue = (n: number) =>
	v.minValue<number, number, () => string>(n, atLeast("number", n));
export const maxValue = (n: number) =>
	v.maxValue<number, number, () => string>(n, atMost("number", n));

/**
 * A copy of `base` that runs `run` instead. Valibot 1.6.0 builds `~standard` once per schema, with a
 * closure over that schema's own `~run`, so a copy must get its own: callers that go through
 * Standard Schema (better-call, TanStack Start's validator) would otherwise reach the original.
 */
type Run = (dataset: v.UnknownDataset, config: v.Config<v.BaseIssue<unknown>>) => unknown;

function withRun<T extends v.GenericSchema>(base: T, run: Run): T {
	const copy = Object.create(base) as T;
	Object.defineProperty(copy, "~run", { value: run });
	Object.defineProperty(copy, "~standard", {
		value: {
			version: 1,
			vendor: "valibot",
			validate: (value: unknown) => run({ value }, v.getGlobalConfig()),
		},
	});
	return copy;
}

/**
 * `v.pipe`, with one thing zod did that Valibot does not: zod measured a length even when the value
 * was of the wrong type, as long as it had one, and reported both ("expected array, received
 * string" and "Too small: expected string to have >=1 characters").
 */
export const pipe = ((
	...items: [v.GenericSchema, ...v.PipeItem<unknown, unknown, v.BaseIssue<unknown>>[]]
) => {
	const piped = (v.pipe as unknown as (...all: unknown[]) => v.GenericSchema)(...items);
	const lengths = items
		.slice(1)
		.filter(
			(item) => item.type === "min_length" || item.type === "max_length",
		) as v.GenericValidation[];
	if (lengths.length === 0) return piped;
	const ceilings = lengths.filter((item) => item.type === "max_length");
	const list = items[0].type === "array";
	const schema = withRun(
		piped as v.GenericSchema,
		(dataset: v.UnknownDataset, config: v.Config<v.BaseIssue<unknown>>) => {
			const input = dataset.value as { length?: unknown } | null | undefined;
			// zod measured a list against its maximum before it read the items: a list that is too
			// long gets that one problem, and nothing about its items or the checks after it.
			if (list && Array.isArray(input)) {
				const over = ceilings.flatMap(
					(action) => action["~run"]({ typed: true, value: input }, config).issues ?? [],
				);
				if (over.length > 0) return { typed: false, value: input, issues: over };
			}
			const out = piped["~run"](dataset, config);
			if (out.typed || input === null || input === undefined || input.length === undefined)
				return out;
			for (const action of lengths) {
				const measured = action["~run"]({ typed: true, value: input }, config);
				if (measured.issues) {
					const found = out as { issues?: v.BaseIssue<unknown>[] };
					found.issues = [...(found.issues ?? []), ...measured.issues];
				}
			}
			return out;
		},
	);
	return schema;
}) as unknown as typeof v.pipe;

/** A string of at least one character. */
export const filled = () => pipe(string(), minLength("string", 1));

/** A string matching a pattern, with zod's words for it unless a message is given. */
export const matching = (regex: RegExp, message?: string) =>
	v.regex<string, string | (() => string)>(regex, message ?? pattern(regex));

export const literal = <T extends string | number>(value: T) => v.literal(value, oneOf([value]));
export const picklist = <const T extends readonly [string, ...string[]]>(values: T) =>
	v.picklist(values, oneOf(values));

export const array = <T extends v.GenericSchema>(item: T) => v.array(item, expected("array"));

/** The words for an unknown key; `issues` (validate.ts) moves such a problem to its object. */
export const UNRECOGNIZED = "Unrecognized key";

/**
 * zod refused an array where it wanted an object; Valibot's objects take one. This keeps zod's
 * answer and leaves everything else to the schema itself, so a variant still sees its entries.
 */
function noArray<T extends v.GenericSchema>(schema: T, type = "object"): T {
	const refuse = v.custom(() => false, expected(type));
	const guarded = withRun(
		schema as T,
		(dataset: v.UnknownDataset, config: v.Config<v.BaseIssue<unknown>>) =>
			Array.isArray(dataset.value)
				? refuse["~run"](dataset, config)
				: schema["~run"](dataset, config),
	);
	return guarded;
}

/**
 * An object with exactly these keys, checked as zod did:
 * - a missing key is checked against its own schema ("expected string, received undefined");
 * - every unknown key is named at once, as a problem of the object;
 * - and an unknown key stops nothing else: a union still takes the shape it fits, and checks
 *   after the object still run. Valibot would mark the whole object as not matching.
 */
export const strictObject = <T extends v.ObjectEntries>(entries: T) => {
	const message = (issue: v.BaseIssue<unknown>): string => {
		const place = issue.path?.at(-1);
		if (!place) return expected("object")(issue);
		const entry = Object.hasOwn(entries, String(place.key))
			? entries[String(place.key)]
			: undefined;
		const missing = entry ? v.safeParse(entry, undefined) : undefined;
		return missing && !missing.success
			? (missing.issues[0]?.message ?? INVALID_INPUT)
			: INVALID_INPUT;
	};
	const strict = v.strictObject(entries, message);
	const loose = v.looseObject(entries, message);
	const schema = withRun(
		strict as typeof strict,
		(dataset: v.UnknownDataset, config: v.Config<v.BaseIssue<unknown>>) => {
			const input = dataset.value;
			const out = loose["~run"](dataset, config) as v.OutputDataset<unknown, v.BaseIssue<unknown>>;
			if (!input || typeof input !== "object") return out;
			// A missing key: zod checked `undefined` against the key's own schema, and reported what
			// that schema said, a union's "Invalid input" included.
			if (out.issues) {
				(out as { issues?: v.BaseIssue<unknown>[] }).issues = out.issues.flatMap((issue) => {
					const place = issue.path?.length === 1 ? issue.path[0] : undefined;
					const entry = place
						? Object.hasOwn(entries, String(place.key))
							? entries[String(place.key)]
							: undefined
						: undefined;
					const absent =
						place && (input as Record<string, unknown>)[String(place.key)] === undefined;
					if (!(place && entry && absent && issue.type === "loose_object")) return [issue];
					const missing = v.safeParse(entry, undefined);
					return missing.success
						? [issue]
						: missing.issues.map((found) => ({ ...found, path: [place, ...(found.path ?? [])] }));
				}) as [v.BaseIssue<unknown>, ...v.BaseIssue<unknown>[]];
			}
			const keys = Object.keys(input).filter((key) => !Object.hasOwn(entries, key));
			if (keys.length === 0) return out;
			const issue: v.BaseIssue<unknown> = {
				kind: "schema",
				type: "strict_object",
				input,
				expected: "never",
				received: keys.map((key) => `"${key}"`).join(" | "),
				message: `${UNRECOGNIZED}${keys.length > 1 ? "s" : ""}: ${keys.map((key) => `"${key}"`).join(", ")}`,
				requirement: undefined,
				path: undefined,
				issues: undefined,
				lang: config.lang,
				abortEarly: config.abortEarly,
				abortPipeEarly: config.abortPipeEarly,
			};
			(out as { issues?: v.BaseIssue<unknown>[] }).issues = [...(out.issues ?? []), issue];
			return out;
		},
	);
	return noArray(schema);
};

/** The words zod used for a value of `key` that names none of the shapes. */
export const DISCRIMINATOR = "Invalid discriminator value.";

/** One of several objects, told apart by `key`, which has to be a literal in each. */
export const variant = <K extends string, T extends v.VariantOptions<K>>(key: K, options: T) => {
	const values = options
		.map(
			(option) =>
				`'${String((option as unknown as { entries: Record<string, { literal: unknown }> }).entries[key]?.literal)}'`,
		)
		.join(" | ");
	return noArray(
		v.variant(key, options, (issue: v.BaseIssue<unknown>): string =>
			issue.path?.length ? `${DISCRIMINATOR} Expected ${values}` : expected("object")(issue),
		),
	);
};

/**
 * Valibot leaves these keys out of a record. A form saved before ids refused them can have one as
 * an id, so they pass under a mark no id can hold, and what was answered is kept.
 */
const SKIPPED = ["constructor", "prototype"];
const renameKeys = (rename: (key: string) => string) => (input: unknown) =>
	typeof input === "object" && input !== null && !Array.isArray(input)
		? Object.fromEntries(Object.entries(input).map(([key, value]) => [rename(key), value]))
		: input;
const mark = (key: string) => (SKIPPED.includes(key) ? `${key} ` : key);
const unmark = (key: string) => (SKIPPED.includes(key.slice(0, -1)) ? key.slice(0, -1) : key);

export const record = <T extends v.GenericSchema>(value: T) =>
	noArray(
		v.pipe(
			v.unknown(),
			v.transform(renameKeys(mark)),
			v.record(string(), value, expected("record")),
			v.transform(renameKeys(unmark)),
		) as unknown as v.GenericSchema<
			Record<string, v.InferInput<T>>,
			Record<string, v.InferOutput<T>>
		>,
		"record",
	);

export const union = <T extends v.UnionOptions>(options: T) => v.union(options, INVALID_INPUT);

/** zod's address pattern, so the page and the server accept exactly what they did. */
const EMAIL =
	/^(?:[A-Za-z0-9_'+-]+\.)*[A-Za-z0-9_'+-]*[A-Za-z0-9_+-]@(?:[A-Za-z0-9][A-Za-z0-9-]*\.)+[A-Za-z]{2,}$/;
export const email = () => v.pipe(string(), v.regex(EMAIL, INVALID_EMAIL));

/** A problem as zod reported it: where, which kind, and what to say. */
export interface ShapeIssue {
	path: PropertyKey[];
	code: string;
	message: string;
}

/**
 * Valibot's issues in zod's places: an unknown key is a problem of its object, as zod had it, and
 * a value that fits none of a union's shapes keeps zod's name for that, `invalid_union`.
 */
export function shapeIssues(issues: readonly v.BaseIssue<unknown>[]): ShapeIssue[] {
	return issues.map((issue) => {
		const path = (issue.path ?? []).map((place) => place.key as PropertyKey);
		return {
			path,
			// zod named a value that fits no shape of a union, or no variant's key, `invalid_union`.
			code:
				issue.type === "union" ||
				(issue.type === "variant" && issue.message.startsWith(DISCRIMINATOR))
					? "invalid_union"
					: issue.type,
			message: issue.message,
		};
	});
}
