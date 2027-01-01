import type { Question } from "@gateweave/forms-schema";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { QuestionInput } from "./inputs";
import { ReviewCard } from "./review-card";
import { RichTextView } from "./rich-text";

const draft = { text: "", option: "", options: [], texts: {}, rows: {} };
const noop = () => {};

describe("author and respondent text direction", () => {
	it("lets each rich-text paragraph choose its direction", () => {
		const html = renderToStaticMarkup(
			createElement(RichTextView, { text: ["מה שלומך? 1.", "مرحبا!"] }),
		);

		expect(html).toContain('dir="auto"');
		expect(html).toContain("text-start");
	});

	it("lets a typed answer choose its direction", () => {
		const question: Question = { id: "note", type: "short_text", label: "הערה" };
		const html = renderToStaticMarkup(
			createElement(QuestionInput, {
				question,
				draft,
				onDraft: noop,
				labelledBy: "note-label",
			}),
		);

		expect(html).toMatch(/<input[^>]*dir="auto"/);
	});

	it("gives a chosen dropdown answer its own direction", () => {
		const question: Question = {
			id: "drop",
			type: "dropdown",
			label: "اختيار",
			options: [
				{ id: "one", label: "First" },
				{ id: "two", label: "مرحبا بالعالم!" },
			],
		};
		const html = renderToStaticMarkup(
			createElement(QuestionInput, {
				question,
				draft: { ...draft, option: "two" },
				onDraft: noop,
				labelledBy: "drop-label",
			}),
		);

		expect(html).toMatch(/<select[^>]*dir="rtl"/);
	});

	it("lets author choices and review rows choose their direction", () => {
		const question: Question = {
			id: "choice",
			type: "single_choice",
			label: "מה לבחור?",
			options: [{ id: "one", label: "אפשרות אחת!" }],
		};
		const inputHtml = renderToStaticMarkup(
			createElement(QuestionInput, {
				question,
				draft,
				onDraft: noop,
				labelledBy: "choice-label",
			}),
		);
		expect(inputHtml).toMatch(/<span dir="auto"[^>]*>אפשרות אחת!<\/span>/);

		const group = {
			id: "group",
			title: "הקבוצה",
			items: [{ id: "item", label: "הפריט" }],
		};
		const section = {
			id: "section",
			type: "repeat" as const,
			title: "החלק",
			groups: [group],
			block: { status: [question], followUps: [] },
		};
		const reviewHtml = renderToStaticMarkup(
			createElement(ReviewCard, {
				card: {
					kind: "review",
					key: "r:group",
					anchor: "s:item",
					sectionId: "section",
					leg: 1,
					legs: 1,
					groupId: "group",
					group: 1,
					groups: 1,
				},
				section,
				group,
				rows: [{ key: "row", label: "השאלה", answer: "התשובה!" }],
				entering: "next",
				last: true,
				onOpen: noop,
				onLeave: noop,
			}),
		);

		expect(reviewHtml).toContain('dir="auto"');
		expect(reviewHtml).toContain("text-start");
	});
});
