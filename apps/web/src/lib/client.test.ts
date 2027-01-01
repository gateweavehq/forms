import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
	completeResponse,
	finishProblem,
	mayHaveHappened,
	type Progress,
	RequestFailed,
	sendDetached,
	sendProgress,
	startResponse,
} from "./client";
import { SaveQueue } from "./save-queue";

// A page and the Worker that answers it are not always of one version: while a deployment
// rolls out, and after one is rolled back with a page still open. The Worker reads a save's
// body strictly, and the queue drops what is refused with a 400. So whatever a newer page adds
// to a save must not be in the body, or an older Worker refuses every answer it sends.

/**
 * What `POST /api/responses/<id>/progress` took before saves had marks, as `server/api.ts` had
 * it then (commit 3d1a65e). Pinned here on purpose, and not imported: it is the rule a Worker
 * from before this change applies, whatever the rule is today. It does not change.
 */
const progressBodyBeforeMarks = z.strictObject({
	answer: z
		.strictObject({
			question: z.string().min(1).max(64),
			item: z.string().min(1).max(64).optional(),
			value: z.unknown(),
			activeMs: z.number(),
		})
		.optional(),
	position: z.string().min(1).max(160).optional(),
});

interface Sent {
	path: string;
	headers: Headers;
	body: unknown;
}

/** A server that takes everything, or fails `failures` times first, and keeps what it was sent. */
function serverThatFails(failures = 0) {
	const sent: Sent[] = [];
	let left = failures;
	vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
		sent.push({
			path,
			headers: new Headers(init.headers),
			body: JSON.parse(String(init.body)),
		});
		if (left-- > 0) return Response.json({ error: "Something went wrong" }, { status: 500 });
		return Response.json({ saved: true });
	});
	return sent;
}

/** The page's queue, sending as the page sends. */
function queueOf() {
	return new SaveQueue(
		(progress: Progress) => sendProgress("a-response", "a-secret", progress),
		() => {},
		() => {
			throw new Error("The server refused a save");
		},
	);
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("starting a response as the page sends it", () => {
	it("sends the Turnstile token it was given, and no empty one", async () => {
		const sent: unknown[] = [];
		vi.stubGlobal("fetch", async (_path: string, init: RequestInit) => {
			sent.push(JSON.parse(String(init.body)));
			return Response.json({ id: "response-id", secret: "response-secret" });
		});

		await startResponse("home-baking", "desk", true, "a-token");
		expect(sent[0]).toEqual({ device: "desk", consent: true, turnstile: "a-token" });
		await startResponse("home-baking", "desk", true);
		expect(sent[1]).toEqual({ device: "desk", consent: true });
		expect(sent[1]).not.toHaveProperty("turnstile");
	});
});

describe("answers kept apart as the page sends them", () => {
	it("carries the send's mark in a header, never in the body", async () => {
		const sent = serverThatFails();
		await sendDetached(
			"home-baking",
			{ email: "reader@example.test" },
			"x0123456789abcdef0123456789abcdef",
		);

		expect(sent).toHaveLength(1);
		expect(sent[0]?.path).toBe("/api/forms/home-baking/detached");
		expect(sent[0]?.body).toEqual({ answers: { email: "reader@example.test" } });
		expect(sent[0]?.body).not.toHaveProperty("save");
		expect(sent[0]?.headers.get("X-Detached-Save")).toBe("x0123456789abcdef0123456789abcdef");
		expect(sent[0]?.headers.has("X-Save")).toBe(false);
		expect(sent[0]?.headers.has("Authorization")).toBe(false);
	});
});

describe("a save as the page sends it", () => {
	it("has a body a Worker from before the marks takes, with the mark in a header", async () => {
		const sent = serverThatFails();
		const queue = queueOf();
		queue.push({
			answer: { question: "made", item: "rye-bread", value: { option: "never" }, activeMs: 900 },
			position: "i:pita:made",
		});
		queue.push({ answer: { question: "often", value: null, activeMs: 0 } });
		queue.push({ position: "q:years" });
		await queue.settled();

		expect(sent).toHaveLength(3);
		for (const { body, path } of sent) {
			expect(path).toBe("/api/responses/a-response/progress");
			// The property itself: the strict rule of the older Worker takes the body as it is.
			expect(progressBodyBeforeMarks.safeParse(body).success).toBe(true);
			expect(body).not.toHaveProperty("save");
		}
		expect(sent[0]?.body).toEqual({
			answer: { question: "made", item: "rye-bread", value: { option: "never" }, activeMs: 900 },
			position: "i:pita:made",
		});
		// The mark is where an older Worker does not look.
		expect(sent[0]?.headers.get("X-Save")).toMatch(/^[0-9a-f]{32}$/);
		expect(sent[1]?.headers.get("X-Save")).toMatch(/^[0-9a-f]{32}$/);
		expect(sent[1]?.headers.get("X-Save")).not.toBe(sent[0]?.headers.get("X-Save"));
		// A note of the place alone has none.
		expect(sent[2]?.headers.has("X-Save")).toBe(false);
		expect(sent[0]?.headers.get("Authorization")).toBe("Bearer a-secret");
	});

	it("says when a save waits for the server's minute, then sends it again", async () => {
		const sent: Sent[] = [];
		let first = true;
		vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
			sent.push({
				path,
				headers: new Headers(init.headers),
				body: JSON.parse(String(init.body)),
			});
			if (first) {
				first = false;
				return Response.json({ error: "busy" }, { status: 429 });
			}
			return Response.json({ saved: true });
		});
		const states: Array<[boolean, number | undefined]> = [];
		const queue = new SaveQueue(
			(progress: Progress) => sendProgress("a-response", "a-secret", progress),
			(failing, status) => states.push([failing, status]),
			() => {},
		);
		queue.push({ answer: { question: "often", value: { option: "weekly" }, activeMs: 900 } });
		await vi.waitFor(() => expect(sent).toHaveLength(1));
		queue.retry();
		await queue.settled();
		queue.stop();

		expect(states).toEqual([
			[true, 429],
			[false, undefined],
		]);
		expect(sent).toHaveLength(2);
	});

	it("is the same request when it is sent again: the same body and the same mark", async () => {
		const sent = serverThatFails(1);
		const queue = queueOf();
		queue.push({ answer: { question: "often", value: { option: "weekly" }, activeMs: 900 } });
		await vi.waitFor(() => expect(sent).toHaveLength(1));
		queue.retry();
		await queue.settled();
		queue.stop();

		expect(sent).toHaveLength(2);
		expect(sent[1]?.body).toEqual(sent[0]?.body);
		expect(sent[1]?.headers.get("X-Save")).toBe(sent[0]?.headers.get("X-Save"));
		expect(progressBodyBeforeMarks.safeParse(sent[1]?.body).success).toBe(true);
	});
});

describe("a refused finish", () => {
	/** A server that answers finishing with this status and body. */
	function refusing(status: number, body: string) {
		vi.stubGlobal(
			"fetch",
			async () => new Response(body, { status, headers: { "Content-Type": "application/json" } }),
		);
	}
	const thrown = async () => {
		try {
			await completeResponse("r1", "secret");
		} catch (error) {
			return error;
		}
		throw new Error("finishing was not refused");
	};

	it("names the missing steps from a 422", async () => {
		refusing(
			422,
			JSON.stringify({
				error: "Some questions that need an answer have none.",
				missing: ["q:a", "q:b"],
			}),
		);
		const error = await thrown();
		expect(error).toBeInstanceOf(RequestFailed);
		expect(finishProblem(error)).toEqual({ kind: "missing", steps: ["q:a", "q:b"] });
	});

	it("says the answers changed on a 409, whichever refusal it is", async () => {
		refusing(409, JSON.stringify({ error: "The answers changed while finishing. Try again." }));
		expect(finishProblem(await thrown())).toEqual({ kind: "changed" });
		refusing(409, JSON.stringify({ error: "stale", feedback: "stale" }));
		expect(finishProblem(await thrown())).toEqual({ kind: "changed" });
	});

	it("keeps the connection message for no answer and for try-again-later answers only", async () => {
		vi.stubGlobal("fetch", async () => {
			throw new TypeError("Failed to fetch");
		});
		expect(finishProblem(await thrown())).toEqual({ kind: "connection" });
		for (const status of [408, 429, 500, 503]) {
			refusing(status, "not json");
			expect(finishProblem(await thrown())).toEqual({ kind: "connection" });
		}
	});

	it("says the response is gone on a 404", async () => {
		refusing(404, JSON.stringify({ error: "There is no such response." }));
		expect(finishProblem(await thrown())).toEqual({ kind: "gone" });
	});

	it("is a plain refusal for anything else, or a 422 without steps", async () => {
		refusing(403, JSON.stringify({ error: "No." }));
		expect(finishProblem(await thrown())).toEqual({ kind: "refused" });
		refusing(422, JSON.stringify({ error: "x", missing: [] }));
		expect(finishProblem(await thrown())).toEqual({ kind: "refused" });
		refusing(422, "[1, 2]");
		expect(finishProblem(await thrown())).toEqual({ kind: "refused" });
	});
});

describe("mayHaveHappened", () => {
	it("is true for a lost or failed reply, and false for a refusal", () => {
		expect(mayHaveHappened(new RequestFailed(0))).toBe(true);
		expect(mayHaveHappened(new RequestFailed(502))).toBe(true);
		expect(mayHaveHappened(new TypeError("cut off"))).toBe(true);
		expect(mayHaveHappened(new RequestFailed(422))).toBe(false);
		expect(mayHaveHappened(new RequestFailed(429))).toBe(false);
	});
});
