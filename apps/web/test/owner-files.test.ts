import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { markedToken, sealSecret } from "../src/server/secret";
import { as, signUp } from "./accounts";
import { type Forms, startForms } from "./forms-worker";
import { plantForm } from "./made-up";

let forms: Forms;
let owner: string;
let other: string;

beforeAll(async () => {
	forms = await startForms();
	owner = await signUp(forms);
	other = await signUp(forms);
});
afterAll(() => forms.dispose());

const create = (cookie: string, definition: unknown) =>
	forms.fetch(
		"/api/owner/forms",
		as(cookie, { method: "POST", body: JSON.stringify({ definition }) }),
	);

const count = async (table: "form" | "response") =>
	(await forms.db.prepare(`SELECT count(*) AS n FROM ${table}`).first<{ n: number }>())?.n;

describe("a create that is sent again", () => {
	it("answers with the form it made, and makes no second one", async () => {
		const definition = plantForm("again-plants");
		expect((await create(owner, definition)).status).toBe(201);
		const before = await count("form");
		const again = await create(owner, definition);
		expect(again.status).toBe(200);
		expect(await again.json()).toEqual({ id: "again-plants" });
		expect(await count("form")).toBe(before);
	});

	it("is refused for another account, and for another definition with that id", async () => {
		const definition = plantForm("held-plants");
		expect((await create(owner, definition)).status).toBe(201);
		expect((await create(other, definition)).status).toBe(409);
		expect((await create(owner, { ...definition, title: "Another title" })).status).toBe(409);
	});
});

describe("a request that is too large", () => {
	it("is refused with the limit and what to paste instead", async () => {
		// A saved page with Turkish and Thai letters, under 4 million characters.
		const page = `<!doctype html><title>Anket</title><p>${"İş ทดสอบ ".repeat(250_000)}</p>`;
		expect(page.length).toBeLessThan(4_000_000);
		const body = JSON.stringify({ kind: "tally", text: page });
		const { headers = {} } = as(owner, { body });
		const refused = await forms.refusedUpload("/api/owner/preview", headers, body);
		expect(refused.status).toBe(413);
		const { error } = (await refused.json()) as { error: string };
		expect(error).toContain("the limit is 4 MB");
		expect(error).toContain("__NEXT_DATA__");
	});
});

describe("a new response's id", () => {
	const FORM = "home-baking";
	/** A mark whose id, as the token comes, begins with "-". About one mark in 64 does. */
	async function markWithDash(from: number): Promise<{ mark: string; token: string }> {
		for (let n = from; ; n++) {
			const mark = n.toString(16).padStart(32, "0");
			const token = await markedToken(mark, `id ${FORM}`, 12);
			if (token.startsWith("-")) return { mark, token };
		}
	}
	const start = async (mark: string) => {
		const response = await forms.fetch(`/api/forms/${FORM}/responses`, {
			method: "POST",
			headers: { "Content-Type": "application/json", "X-Start": mark },
			body: JSON.stringify({ device: "phone", consent: true }),
		});
		expect(response.status).toBe(201);
		return (await response.json()) as { id: string; secret: string };
	};

	it('never begins with "-", also when the same start is sent again', async () => {
		const { mark } = await markWithDash(0);
		const first = await start(mark);
		expect(first.id.startsWith("-")).toBe(false);
		const before = await count("response");
		expect(await start(mark)).toEqual(first);
		expect(await count("response")).toBe(before);
	});

	it("stays as stored for a start that an earlier version answered", async () => {
		const { mark, token } = await markWithDash(1_000_000);
		const secret = await markedToken(mark, `secret ${FORM}`, 32);
		// The response as the earlier version stored it: made now, then given its old id.
		const made = await start(mark);
		await forms.db
			.prepare("UPDATE response SET id = ?, secret_seal = ? WHERE id = ?")
			.bind(token, await sealSecret(token, secret), made.id)
			.run();
		const before = await count("response");
		expect((await start(mark)).id).toBe(token);
		expect(await count("response")).toBe(before);
	});
});
