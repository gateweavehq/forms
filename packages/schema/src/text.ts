import * as v from "valibot";
import { array, boolean, filled, minLength, pipe, strictObject, string, union } from "./shape";

/**
 * Whether a link may go into a form. A definition can come from an import or from someone else,
 * and `javascript:` in a link would run in the respondent's page.
 */
export function isSafeHref(href: string): boolean {
	return /^(https?:\/\/|mailto:)/i.test(href.trim());
}

export const spanSchema = strictObject({
	text: filled(),
	bold: v.optional(boolean()),
	italic: v.optional(boolean()),
	href: v.optional(
		pipe(string(), v.check(isSafeHref, "A link has to start with https://, http:// or mailto:")),
	),
});

/** One paragraph: plain text, or spans when part of it is bold, italic or a link. */
export const paragraphSchema = union([string(), pipe(array(spanSchema), minLength("array", 1))]);

/**
 * Text an author writes around the questions: a consent text, a section's introduction, an
 * item's longer detail. Paragraphs only, with bold, italic and links. A line break inside a
 * paragraph is a newline in its text. It is data, never HTML, so nothing in it can run.
 */
export const richTextSchema = pipe(array(paragraphSchema), minLength("array", 1));

export type Span = v.InferOutput<typeof spanSchema>;
export type Paragraph = v.InferOutput<typeof paragraphSchema>;
export type RichText = v.InferOutput<typeof richTextSchema>;

/** The words of a rich text without their formatting, one paragraph to a line. */
export function plainText(text: RichText): string {
	return text
		.map((paragraph) =>
			typeof paragraph === "string" ? paragraph : paragraph.map((span) => span.text).join(""),
		)
		.join("\n");
}
