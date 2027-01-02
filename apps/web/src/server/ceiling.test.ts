import { describe, expect, it } from "vitest";
import { withinCeiling } from "./ceiling";
import { Refusal } from "./refusal";

describe("withinCeiling", () => {
	it("refuses when the counter says the minute is full", async () => {
		const limiter = { limit: async () => ({ success: false }) } as RateLimit;
		await expect(withinCeiling(limiter, "a-key", "Wait a minute.")).rejects.toBeInstanceOf(Refusal);
	});

	it("lets a real request through when the counter cannot be read", async () => {
		const limiter = {
			limit: async () => {
				throw new Error("counter unavailable");
			},
		} as RateLimit;
		await expect(withinCeiling(limiter, "a-key", "Wait a minute.")).resolves.toBeUndefined();
	});
});
