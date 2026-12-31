import { detachedQuestions, RESERVED_QUESTION_IDS } from "@gateweave/forms-schema";
import { describe, expect, it } from "vitest";
import {
	answerColumns,
	codebookCsv,
	detachedCsv,
	FIXED_COLUMNS,
	responsesCsv,
	toCsv,
} from "../src";
import { games, responses } from "./games";

const lines = (csv: string) => csv.split("\r\n");

describe("CSV", () => {
	it("quotes a cell that holds a comma, a quote or a line break, and ends every row", () => {
		expect(
			toCsv(
				["a", "b"],
				[
					["x,y", 'say "hi"'],
					["two\nlines", 3],
				],
			),
		).toBe('a,b\r\n"x,y","say ""hi"""\r\n"two\nlines",3\r\n');
	});

	it("keeps a spreadsheet from running an answer as a formula", () => {
		expect(toCsv(["a"], [["=1+1"], ["+1"], ["-1"], ["@x"], [-1]])).toBe(
			"a\r\n'=1+1\r\n'+1\r\n'-1\r\n'@x\r\n-1\r\n",
		);
	});

	it("does so when the formula hides behind a tab or a carriage return", () => {
		// Some spreadsheets drop those two from the start of a cell and then read what follows.
		// The carriage return also has to be quoted, like any line break in a cell.
		expect(toCsv(["a"], [["\t=1+1"], ["\r=1+1"]])).toBe('a\r\n"\'\t\'=1+1"\r\n"\'\r=1+1"\r\n');
	});

	it("keeps an answer with a semicolon or a tab in one quoted cell", () => {
		expect(toCsv(["a"], [["one; two"], ["one\ttwo"]])).toBe('a\r\n"one; two"\r\n"one\ttwo"\r\n');
	});

	it("guards a formula that would start a cell where the text is split there", () => {
		// A spreadsheet that separates by semicolon or tab does not honour a quote in the middle
		// of its line, so the quotes alone would still leave `=1+1` at the start of a cell.
		expect(toCsv(["a"], [["x;=1+1"], ["x\t@y;-1;+1"]])).toBe(
			"a\r\n\"x;'=1+1\"\r\n\"x\t'@y;'-1;'+1\"\r\n",
		);
	});

	it("leaves an ordinary answer as it was typed", () => {
		expect(toCsv(["a"], [["Too hard - I stopped at 2+2 = 4"]])).toBe(
			"a\r\nToo hard - I stopped at 2+2 = 4\r\n",
		);
	});

	it("names its own columns by the ids no question may have", () => {
		expect(FIXED_COLUMNS).toEqual([...RESERVED_QUESTION_IDS]);
		expect(lines(responsesCsv(games, []))[0]?.split(",").slice(0, 5)).toEqual(FIXED_COLUMNS);
	});
});

describe("the wide export", () => {
	const csv = responsesCsv(games, responses);

	it("escapes a response id that starts with a hyphen", () => {
		const [first] = responses;
		if (!first) throw new Error("The first response fixture is missing");
		const exported = responsesCsv(games, [{ ...first, id: "-example" }]);
		expect(lines(exported)[1]).toMatch(/^'-example,desk,/);
	});

	it("has a column for each thing asked, an item's questions under the item", () => {
		expect(lines(csv)[0]).toBe(
			[
				"response,device,started,completed,active_seconds",
				"plays,owned,likes.strategy,likes.party,likes.coop,likes.other,likes.other.text",
				"chess.played,chess.why-not,go.played,go.why-not,draughts.played,draughts.why-not",
				"catan.played,catan.why-not,carcassonne.played,carcassonne.why-not",
				"note",
			].join(","),
		);
	});

	it("has one row for each response, complete or not", () => {
		// A header, eight responses, and the empty string after the last line end.
		expect(lines(csv)).toHaveLength(10);
		expect(lines(csv)[1]).toBe(
			[
				"r1,desk,2026-01-01T00:00:00.000Z,2026-01-01T00:10:00.000Z,19",
				"weekly,10,1,0,1,0,",
				"often,,often,,often,",
				"once,,never,Too long",
				'"He said ""no"", twice"',
			].join(","),
		);
		expect(lines(csv)[3]).toBe(
			[
				"r3,phone,2026-01-01T00:00:00.000Z,2026-01-01T00:10:00.000Z,4",
				"weekly,20,1,0,0,1,Solo",
				"never,,never,,never,",
				"never,,never,",
				"",
			].join(","),
		);
	});

	it("leaves a question that was not answered empty, whether it was seen or not", () => {
		// r4 saw "owned" and left it; r6 saw nothing at all.
		expect(lines(csv)[4]?.startsWith("r4,desk,2026-01-01T00:00:00.000Z,")).toBe(true);
		expect(lines(csv)[4]?.split(",").slice(5, 12)).toEqual(["rarely", "", "", "", "", "", ""]);
		expect(lines(csv)[6]).toBe(`r6,phone,2026-01-01T00:00:00.000Z,,0${",".repeat(18)}`);
	});

	it("does not run what someone typed", () => {
		expect(lines(csv)[2]?.endsWith(",'=cmd()")).toBe(true);
	});

	it("never has a detached answer's column", () => {
		expect(answerColumns(games).some((column) => column.questionId === "email")).toBe(false);
	});
});

describe("the codebook", () => {
	const rows = lines(codebookCsv(games));

	it("has a row for every column of the wide export, in its order", () => {
		const names = rows.slice(1, -1).map((row) => row.split(",")[0]);
		expect(names).toEqual(lines(responsesCsv(games, []))[0]?.split(","));
	});

	it("says what each column's values mean", () => {
		expect(rows).toContain(
			'plays,plays,,single_choice,How often do you play?,"weekly = Most weeks; monthly = About once a month; rarely = Rarely"',
		);
		expect(rows).toContain(
			'likes.party,likes,,multiple_choice,Which kinds do you like? [Party],"1 = chosen; 0 = not chosen"',
		);
		expect(rows).toContain(
			"go.why-not,why-not,go,short_text,Why have you never played Go?,The text",
		);
	});
});

describe("the detached export", () => {
	it("has the detached questions' columns and nothing that names a response", () => {
		const csv = detachedCsv(detachedQuestions(games), [
			{ email: "a@example.test" },
			{ email: "b@example.test" },
		]);
		expect(csv).toBe("email\r\na@example.test\r\nb@example.test\r\n");
	});
});
