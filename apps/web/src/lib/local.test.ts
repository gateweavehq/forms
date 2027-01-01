import type { ResponseAnswers } from "@gateweave/forms-schema";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	forgetResponse,
	keepUnsent,
	rememberedResponse,
	rememberResponse,
	stillCurrent,
	unsentProgress,
	withUnsent,
} from "./local";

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

	it("keeps what another tab left when this one keeps or finishes its own", () => {
		const mine = { answer: { question: "a", value: "1", activeMs: 1 }, save: "mine" };
		const theirs = { answer: { question: "b", value: "2", activeMs: 1 }, save: "theirs" };
		keepUnsent("r1", [theirs]);
		keepUnsent("r1", [mine]);
		expect(unsentProgress("r1")).toEqual([theirs, mine]);
		keepUnsent("r1", [], mine);
		expect(unsentProgress("r1")).toEqual([theirs]);
	});

	it("forgets a response only by its own id, so that a newer one is kept", () => {
		rememberResponse("form", { id: "second", secret: "s" });
		forgetResponse("form", "first");
		expect(rememberedResponse("form")?.id).toBe("second");
		forgetResponse("form", "second");
		expect(rememberedResponse("form")).toBeUndefined();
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

describe("an unsent answer and a newer one from another device", () => {
	const holding = (value: string | undefined): ResponseAnswers => ({
		version: 1 as const,
		questions: value === undefined ? {} : { q: { value, activeMs: 1, changes: 0 } },
		items: {},
	});
	const save = (value: string, replaced: string | null) => ({
		answer: { question: "q", value, activeMs: 1 },
		replaced,
		save: value,
	});

	it("is left out when the server holds neither what it replaced nor what it says", () => {
		const { current, overtaken } = stillCurrent(holding("phone"), [save("laptop", "before")]);
		expect(current).toEqual([]);
		expect(overtaken).toHaveLength(1);
	});

	it("goes when the server still holds what it replaced, or already holds it", () => {
		expect(stillCurrent(holding("before"), [save("new", "before")]).current).toHaveLength(1);
		expect(stillCurrent(holding("new"), [save("new", "before")]).current).toHaveLength(1);
		expect(stillCurrent(holding(undefined), [save("new", null)]).current).toHaveLength(1);
	});

	it("follows a chain of unsent saves of one question", () => {
		const chain = [save("one", "before"), save("two", "one")];
		expect(stillCurrent(holding("before"), chain).current).toEqual(chain);
		expect(stillCurrent(holding("phone"), chain).overtaken).toEqual(chain);
	});

	it("goes as before when it was kept without saying what it replaced", () => {
		const { answer } = save("old", null);
		expect(stillCurrent(holding("phone"), [{ answer, save: "x" }]).current).toHaveLength(1);
	});
});
