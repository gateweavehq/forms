import { describe, expect, it, vi } from "vitest";
import type { Database } from "./db";
import { runSteps } from "./jobs";

/** A database whose first `failures` writes are refused. */
function refusing(failures: number) {
	const write = vi.fn(async () => {
		if (write.mock.calls.length <= failures) throw new Error("refused");
	});
	const db = { insert: () => ({ values: () => ({ onConflictDoUpdate: write }) }) };
	return { db: db as unknown as Database, write };
}

const STEP = { name: "ended-sessions" as const, run: async () => {} };

describe("the record of a run", () => {
	it("is tried once more when it cannot be written", async () => {
		const { db, write } = refusing(1);
		await runSteps(db, [STEP]);
		expect(write).toHaveBeenCalledTimes(2);
	});

	it("fails the run when the second try is refused too", async () => {
		const { db, write } = refusing(2);
		await expect(runSteps(db, [STEP])).rejects.toThrow("refused");
		expect(write).toHaveBeenCalledTimes(2);
	});
});
