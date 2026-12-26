import * as v from "valibot";
import { conditionSchema } from "./rules";
import {
	array,
	boolean,
	filled,
	integer,
	literal,
	matching,
	maxLength,
	maxValue,
	minLength,
	minValue,
	number,
	picklist,
	pipe,
	strictObject,
	string,
	variant,
} from "./shape";
import { richTextSchema } from "./text";

/** The version of the definition's format. A breaking change to a shape below raises it. */
export const DEFINITION_VERSION = 1;

/**
 * Ids are what answers are stored under and what rules point at, so they have to stay the same
 * while wording changes. Lowercase letters, digits, `-` and `_`: safe in an address and as a
 * column name in an export.
 */
export const idSchema = pipe(
	string(),
	matching(
		/^[a-z0-9][a-z0-9_-]*$/,
		"An id is lowercase letters, digits, - and _, starting with a letter or digit",
	),
	maxLength("string", 64),
);

const label = filled();

export const optionSchema = strictObject({
	id: idSchema,
	label,
	/** Asks for a line of text when chosen, as in "Other, please specify". */
	specify: v.optional(boolean()),
});

const rowSchema = strictObject({ id: idSchema, label });
const columnSchema = strictObject({ id: idSchema, label });
const fieldSchema = strictObject({
	id: idSchema,
	label,
	placeholder: v.optional(string()),
	/** This field has to be filled, whether or not the question as a whole is required. */
	required: v.optional(boolean()),
});

const questionBase = {
	id: idSchema,
	/** The question as asked. Inside a block it may use `{{item.label}}` or `{{item.name}}`. */
	label,
	/** Shown under the question, always. */
	description: v.optional(richTextSchema),
	/** Shown under the question behind a "more" control. */
	detail: v.optional(richTextSchema),
	/**
	 * A question can be passed without an answer unless this is set. Set, it means all of the
	 * question: every row of a grid, every field, a ranking of every option.
	 */
	required: v.optional(boolean()),
	showIf: v.optional(conditionSchema),
	/**
	 * The answer is asked at the end and stored apart, without anything that names the response:
	 * for contact details a study wants kept away from the answers. That is less than
	 * unlinkable, and a form's own text must not promise more (docs/architecture.md).
	 */
	detached: v.optional(boolean()),
};

const options = pipe(array(optionSchema), minLength("array", 1));

export const questionSchema = variant("type", [
	strictObject({
		...questionBase,
		type: literal("short_text"),
		placeholder: v.optional(string()),
	}),
	strictObject({
		...questionBase,
		type: literal("long_text"),
		placeholder: v.optional(string()),
	}),
	strictObject({
		...questionBase,
		type: literal("number"),
		placeholder: v.optional(string()),
		min: v.optional(number()),
		max: v.optional(number()),
		integer: v.optional(boolean()),
	}),
	strictObject({ ...questionBase, type: literal("email"), placeholder: v.optional(string()) }),
	strictObject({ ...questionBase, type: literal("single_choice"), options }),
	strictObject({
		...questionBase,
		type: literal("multiple_choice"),
		options,
		/** The most options that may be chosen, as in "up to 3". */
		max: v.optional(pipe(integer(), minValue(1))),
	}),
	strictObject({ ...questionBase, type: literal("dropdown"), options }),
	// zod checked both lengths here, the list's own and the ranking's, and reported each.
	strictObject({
		...questionBase,
		type: literal("ranking"),
		options: pipe(array(optionSchema), minLength("array", 1), minLength("array", 2)),
	}),
	/** Rows with one choice each among the same columns. */
	strictObject({
		...questionBase,
		type: literal("grid"),
		rows: pipe(array(rowSchema), minLength("array", 1)),
		columns: pipe(array(columnSchema), minLength("array", 2)),
	}),
	/** Several short lines under one question, each with its own label. */
	strictObject({
		...questionBase,
		type: literal("fields"),
		fields: pipe(array(fieldSchema), minLength("array", 1)),
	}),
]);

export const itemSchema = strictObject({
	id: idSchema,
	/** What the card is headed with. */
	label,
	/**
	 * What `{{item.name}}` puts into a question's wording, when that differs from the label (a
	 * label may carry a code, as in "B2: Rye bread"). The label when absent.
	 */
	name: v.optional(label),
	/** One line saying what the item is, shown under the label. */
	definition: v.optional(filled()),
	/** Longer text behind a "more" control. */
	detail: v.optional(richTextSchema),
});

export const groupSchema = strictObject({
	id: idSchema,
	title: label,
	items: pipe(array(itemSchema), minLength("array", 1)),
});

export const blockSchema = strictObject({
	/** Asked for every item of a group, one item to a card, before any follow-up. */
	status: pipe(array(questionSchema), minLength("array", 1)),
	/** Asked after a group's status questions, only for the items their rules match. */
	followUps: v.optional(array(questionSchema), () => []),
	/**
	 * Introduces a group's follow-ups. `{{count}}` is the number of items that have any, as in
	 * "You stopped making {{count}} of these. A few questions about each."
	 */
	followUpsIntro: v.optional(filled()),
});

const sectionBase = {
	id: idSchema,
	title: label,
	text: v.optional(richTextSchema),
	/**
	 * Roughly how long the section takes, in minutes, as its author judges it. Shown on the
	 * section's opening card as "About 3 minutes"; never counted down, and never added up.
	 */
	minutes: v.optional(pipe(integer(), minValue(1), maxValue(600))),
};

export const questionsSectionSchema = strictObject({
	...sectionBase,
	type: literal("questions"),
	/** May be empty: a section of text alone. */
	questions: array(questionSchema),
});

export const repeatSectionSchema = strictObject({
	...sectionBase,
	type: literal("repeat"),
	groups: pipe(array(groupSchema), minLength("array", 1)),
	block: blockSchema,
});

export const sectionSchema = variant("type", [questionsSectionSchema, repeatSectionSchema]);

export const consentSchema = strictObject({
	title: v.optional(label),
	text: richTextSchema,
	/** What the person agrees to by ticking, in the first person. */
	statement: label,
});

export const endSchema = strictObject({
	title: v.optional(label),
	text: v.optional(richTextSchema),
});

/**
 * Who runs the study and decides what its answers are used for: the one a person answering can
 * turn to. Shown on the first page, so both lines are short.
 */
export const controllerSchema = strictObject({
	/** A person or an organisation, as they would sign a letter. */
	name: pipe(string(), v.trim(), minLength("string", 1), maxLength("string", 200)),
	/** A way to reach them that a stranger can use: an email address, a page, a postal address. */
	contact: pipe(string(), v.trim(), minLength("string", 1), maxLength("string", 300)),
});

/**
 * Until when a person can take their answers back themselves, with the address they answered
 * from. `until-closed`: also after finishing, for as long as the form takes answers.
 * `until-complete`: only before finishing; afterwards they have to ask whoever runs the study.
 */
export const withdrawalSchema = picklist(["until-closed", "until-complete"]);

/** Exact public values a product may offer to an embedded respondent. */
const embedValues = pipe(
	array(
		pipe(string(), minLength("string", 1), maxLength("string", 64), matching(/^[a-zA-Z0-9_/-]+$/)),
	),
	maxLength("array", 32),
);
export const embedSchema = strictObject({
	origin: pipe(
		string(),
		maxLength("string", 255),
		matching(/^(?:https:\/\/[a-z0-9.-]+|http:\/\/(?:localhost|127\.0\.0\.1))(?::[0-9]{1,5})?$/),
	),
	context: strictObject({
		product: v.optional(embedValues),
		publicVersion: v.optional(embedValues),
		publicRoute: v.optional(embedValues),
		planCategory: v.optional(embedValues),
	}),
});

const contextValue = pipe(string(), minLength("string", 1), maxLength("string", 64));

export const embedContextSchema = strictObject({
	product: v.optional(contextValue),
	publicVersion: v.optional(contextValue),
	publicRoute: v.optional(contextValue),
	planCategory: v.optional(contextValue),
});

export type EmbedContext = v.InferOutput<typeof embedContextSchema>;

export function acceptedEmbedContext(
	definition: Pick<Definition, "embed">,
	value: unknown,
): EmbedContext | undefined {
	const parsed = v.safeParse(embedContextSchema, value);
	if (!parsed.success || !definition.embed) return undefined;
	for (const [key, given] of Object.entries(parsed.output)) {
		if (!definition.embed.context[key as keyof EmbedContext]?.includes(given)) return undefined;
	}
	return parsed.output;
}

/** What a definition that does not say gets: the rule that leaves the person more. */
export const DEFAULT_WITHDRAWAL = "until-closed" satisfies v.InferOutput<typeof withdrawalSchema>;

/**
 * A form: ordered sections, which the person answering sees as legs. This checks shapes only;
 * `parseDefinition` also checks that ids are unique and that rules point at real, earlier
 * questions.
 */
export const definitionSchema = strictObject({
	version: literal(DEFINITION_VERSION),
	/** Names the form in its address, `/f/<id>`. */
	id: idSchema,
	title: label,
	/**
	 * Optional here, so that a draft and an import can exist without one. A form cannot be
	 * opened for answers until it has one: the app refuses, not this shape.
	 */
	controller: v.optional(controllerSchema),
	/**
	 * Left out, it is `until-closed`. Not filled in on parsing: a stored definition is named by
	 * a hash of its content, which a default written into it would change. Read it with
	 * `withdrawalOf`. It is part of the definition because the first page states it, and a
	 * response keeps the definition it began under: what a person was told is what holds.
	 */
	withdrawal: v.optional(withdrawalSchema),
	/** Shown before any question, when the form has one. Nothing is stored until it is given. */
	consent: v.optional(consentSchema),
	/** The one host origin and public context values allowed for this published definition. */
	embed: v.optional(embedSchema),
	sections: pipe(array(sectionSchema), minLength("array", 1)),
	end: v.optional(endSchema),
});

/** Until when a response to this definition can be taken back by the person who gave it. */
export function withdrawalOf(definition: { withdrawal?: Withdrawal | undefined }): Withdrawal {
	return definition.withdrawal ?? DEFAULT_WITHDRAWAL;
}

export type Option = v.InferOutput<typeof optionSchema>;
export type Question = v.InferOutput<typeof questionSchema>;
export type QuestionType = Question["type"];
export type Item = v.InferOutput<typeof itemSchema>;
export type Group = v.InferOutput<typeof groupSchema>;
export type Block = v.InferOutput<typeof blockSchema>;
export type QuestionsSection = v.InferOutput<typeof questionsSectionSchema>;
export type RepeatSection = v.InferOutput<typeof repeatSectionSchema>;
export type Section = v.InferOutput<typeof sectionSchema>;
export type Consent = v.InferOutput<typeof consentSchema>;
export type Controller = v.InferOutput<typeof controllerSchema>;
export type Withdrawal = v.InferOutput<typeof withdrawalSchema>;
export type Definition = v.InferOutput<typeof definitionSchema>;
/** A definition as written, before defaults are filled in. */
export type DefinitionInput = v.InferInput<typeof definitionSchema>;
