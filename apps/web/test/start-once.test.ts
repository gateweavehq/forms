import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Forms, startForms } from "./forms-worker";

let forms: Forms;

beforeAll(async () => {
	forms = await startForms();
});
afterAll(() => forms.dispose());

const MARK = "0123456789abcdef0123456789abcdef";

async function start(mark?: string) {
	const response = await forms.fetch("/api/forms/home-baking/responses", {
		method: "POST",
		headers: { "Content-Type": "application/json", ...(mark ? { "X-Start": mark } : {}) },
		body: JSON.stringify({ device: "phone", consent: true }),
	});
	expect(response.status).toBe(201);
	return (await response.json()) as { id: string; secret: string };
}

async function responses() {
	const row = await forms.db.prepare("SELECT count(*) AS n FROM response").first<{ n: number }>();
	return row?.n;
}

describe("a start that is sent twice", () => {
	it("makes one response and answers both with it, at once or one after the other", async () => {
		const before = (await responses()) ?? 0;
		const [first, second] = await Promise.all([start(MARK), start(MARK)]);
		const third = await start(MARK);
		expect(second).toEqual(first);
		expect(third).toEqual(first);
		expect(await responses()).toBe(before + 1);
		const read = await forms.fetch(`/api/responses/${first.id}`, {
			headers: { Authorization: `Bearer ${third.secret}` },
		});
		expect(read.status).toBe(200);
	});

	it("is another start with another mark, and without one as before", async () => {
		const marked = await start("f".repeat(32));
		const other = await start("e".repeat(32));
		const unmarked = [await start(), await start(), await start("not a mark")];
		const ids = [marked, other, ...unmarked].map((each) => each.id);
		expect(new Set(ids).size).toBe(ids.length);
	});
});
