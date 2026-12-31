import { type Definition, emptyAnswers } from "@gateweave/forms-schema";
import { describe, expect, it } from "vitest";
import { questionSummaries, type ResponseRecord, repeatTables, responsesCsv } from "../src";

// A form saved before ids refused the names every object has a property for.
const definition = {
	version: 1,
	id: "made-up",
	title: "Made up",
	sections: [
		{
			type: "questions",
			id: "one",
			title: "One",
			questions: [
				{ id: "constructor", type: "short_text", label: "Q" },
				{
					id: "g",
					type: "grid",
					label: "G",
					rows: [{ id: "constructor", label: "R" }],
					columns: [{ id: "yes", label: "Yes" }],
				},
				{ id: "f", type: "fields", label: "F", fields: [{ id: "constructor", label: "F" }] },
				{
					id: "m",
					type: "multiple_choice",
					label: "M",
					options: [{ id: "constructor", label: "O", specify: true }],
				},
			],
		},
	],
} as unknown as Definition;

const answer = <T>(value: T) => ({ value, activeMs: 0, changes: 0 });

const record = (id: string, answers: ResponseRecord["answers"]): ResponseRecord => ({
	id,
	device: "phone",
	createdAt: 0,
	completedAt: 1,
	position: null,
	answers,
});

const given = [
	record("r1", emptyAnswers()),
	record("r2", {
		...emptyAnswers(),
		questions: {
			g: answer({ rows: {} }),
			f: answer({ fields: {} }),
			m: answer({ options: ["constructor"], texts: {} }),
		},
	}),
];

describe("a form with an id that every object has a property for", () => {
	it("exports empty cells for what was not answered", () => {
		const lines = responsesCsv(definition, given).split("\r\n");
		expect(lines[1]?.split(",").slice(5)).toEqual(["", "", "", "", ""]);
		expect(lines[2]?.split(",").slice(5)).toEqual(["", "", "", "1", ""]);
	});

	it("summarizes it", () => {
		const summaries = questionSummaries(definition, given);
		expect(JSON.stringify(summaries)).not.toContain("native code");
		expect(summaries[0]?.questions[0]).toMatchObject({ id: "constructor" });
		expect(() => repeatTables(definition, given)).not.toThrow();
	});
});
