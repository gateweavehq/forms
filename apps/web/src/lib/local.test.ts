import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { keepUnsent, unsentProgress, withUnsent } from "./local";

const empty = { version: 1 as const, questions: {}, items: {} };

describe("what a response's page left unsent", () => {
	let stored: Map<string, string>;
	beforeEach(() => {
		stored = new Map();
		Object.assign(globalThis, {
			window: {
				localStorage: {
					getItem: (key: string) => stored.get(key) ?? null,
					setItem: (key: string, value: string) => stored.set(key, value),
					removeItem: (key: string) => stored.delete(key),
				},
			},
		});
	});
	afterEach(() => {
		Reflect.deleteProperty(globalThis, "window");
	});

	it("is read back as it was kept, and forgotten when nothing is waiting", () => {
		const waiting = [
			{ answer: { question: "q", value: "yes", activeMs: 3 }, save: "mark" },
			{ position: "q:two" },
		];
		keepUnsent("r1", waiting);
		expect(unsentProgress("r1")).toEqual(waiting);
		expect(unsentProgress("r2")).toEqual([]);
		keepUnsent("r1", []);
		expect(stored.size).toBe(0);
	});

	it("reads as nothing when storage holds something else", () => {
		stored.set("forms:unsent:r1", "not json");
		expect(unsentProgress("r1")).toEqual([]);
		stored.set("forms:unsent:r1", JSON.stringify([{ answer: { question: 7 } }]));
		expect(unsentProgress("r1")).toEqual([]);
	});

	it("shows unsent answers over the server's, adding their time", () => {
		const server = {
			version: 1 as const,
			questions: { q: { value: "old", activeMs: 10, changes: 1 } },
			items: {},
		};
		const shown = withUnsent(server, [
			{ answer: { question: "q", value: "new", activeMs: 5 } },
			{ answer: { question: "r", value: "also", activeMs: 2 } },
			{ position: "q:r" },
		]);
		expect(shown.questions).toEqual({
			q: { value: "new", activeMs: 15, changes: 1 },
			r: { value: "also", activeMs: 2, changes: 0 },
		});
		expect(withUnsent(empty, [])).toBe(empty);
	});
});
