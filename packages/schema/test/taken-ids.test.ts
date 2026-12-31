import * as v from "valibot";
import { describe, expect, it } from "vitest";
import {
	answerValueSchema,
	checkDefinition,
	type Definition,
	missingFrom,
	type Question,
} from "../src";

const TAKEN = ["constructor", "prototype"];

const form = (question: object): Definition =>
	({
		version: 1,
		id: "made-up",
		title: "Made up",
		sections: [{ type: "questions", id: "one", title: "One", questions: [question] }],
	}) as unknown as Definition;

const grid = (row: string) =>
	({
		id: "g",
		type: "grid",
		label: "G",
		required: true,
		rows: [{ id: row, label: "R" }],
		columns: [{ id: "yes", label: "Yes" }],
	}) as unknown as Question;

describe("ids that every object already has a property for", () => {
	it.each(TAKEN)("refuses %s as a question's, an option's, a row's or a field's id", (id) => {
		const questions = [
			{ id, type: "short_text", label: "Q" },
			{ id: "q", type: "single_choice", label: "Q", options: [{ id, label: "O" }] },
			grid(id),
			{ id: "f", type: "fields", label: "F", fields: [{ id, label: "F" }] },
		];
		for (const question of questions) {
			expect(checkDefinition(form(question)).map(({ message }) => message)).toEqual([
				expect.stringContaining(`"${id}" cannot be`),
			]);
		}
	});

	it.each(TAKEN)("keeps an answer keyed by %s on a form that already has it", (id) => {
		const parsed = v.parse(answerValueSchema(grid(id)), { rows: { [id]: "yes" } });
		expect(parsed).toEqual({ rows: { [id]: "yes" } });
		expect(missingFrom(grid(id), parsed)).toBeUndefined();
	});

	it("does not take what an object inherits for an answer", () => {
		expect(missingFrom(grid("constructor"), { rows: { other: "yes" } })).toEqual({
			kind: "rows",
			rows: ["constructor"],
		});
		const fields = {
			id: "f",
			type: "fields",
			label: "F",
			required: true,
			fields: [{ id: "constructor", label: "F" }],
		} as unknown as Question;
		expect(missingFrom(fields, null)).toEqual({ kind: "fields", fields: ["constructor"] });
	});
});
