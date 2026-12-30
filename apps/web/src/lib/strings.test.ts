import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { strings } from "./strings";

/**
 * What the storage of a detached answer gives is "nothing that names your response". An operator
 * could still pair the two (docs/architecture.md says how), so these words promise too much.
 */
const TOO_MUCH = /cannot be linked|can ?not be linked|unlinkable|anonymous|nothing that links/i;

describe("what the app and its examples promise", () => {
	it("is never more than the storage gives", () => {
		expect(JSON.stringify(strings)).not.toMatch(TOO_MUCH);
		const examples = new URL("../../../../examples/", import.meta.url);
		for (const file of readdirSync(examples)) {
			expect(readFileSync(new URL(file, examples), "utf8"), file).not.toMatch(TOO_MUCH);
		}
	});

	it("says what is true of a detached answer", () => {
		expect(strings.end.detachedBody).toContain("without anything that names your response");
	});
});

describe("the Tally import preview", () => {
	const { source, repeat } = strings.owner.bringIn;

	it("counts pages, blocks and rules independently", () => {
		expect(source(1, 1, 1)).toBe("The Tally form has 1 page, 1 block and 1 rule.");
		expect(source(1, 2, 0)).toBe("The Tally form has 1 page, 2 blocks and 0 rules.");
		expect(source(3, 41, 2)).toBe("The Tally form has 3 pages, 41 blocks and 2 rules.");
	});

	it("uses the total number of items, even when there is only one group", () => {
		expect(repeat([1], 1)).toBe("1 item in 1 group (1), 1 question for each");
		expect(repeat([3], 1)).toBe("3 items in 1 group (3), 1 question for each");
		expect(repeat([1, 2], 4)).toBe("3 items in 2 groups (1, 2), 4 questions for each");
	});
});
