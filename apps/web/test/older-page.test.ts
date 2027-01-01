import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { as, signUp } from "./accounts";
import { type Forms, startForms } from "./forms-worker";
import { plantForm } from "./made-up";

/**
 * What an owner's page that was opened a while ago may still do: it names what it showed, and is
 * refused where that is no longer so. A request that names nothing works as it always did.
 */

let forms: Forms;
let cookie: string;

beforeAll(async () => {
	forms = await startForms({ settings: { FORMS_PRIVATE_ENTRY: "1" } });
	cookie = await signUp(forms);
});
afterAll(() => forms.dispose());

const json = { "Content-Type": "application/json" };
let made = 0;

function call(method: string, path: string, body?: unknown): Promise<Response> {
	return forms.fetch(
		`/api/owner/${path}`,
		as(cookie, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
	);
}

async function bringIn(): Promise<string> {
	const id = `older-page-${++made}`;
	expect((await call("POST", "forms", { definition: plantForm(id) })).status).toBe(201);
	expect((await call("POST", `forms/${id}/state`, { state: "open" })).status).toBe(200);
	return id;
}

async function start(id: string): Promise<{ id: string; secret: string }> {
	const response = await forms.fetch(`/api/forms/${id}/responses`, {
		method: "POST",
		headers: json,
		body: JSON.stringify({ device: "tablet" }),
	});
	expect(response.status).toBe(201);
	return (await response.json()) as { id: string; secret: string };
}

async function finish({ id, secret }: { id: string; secret: string }): Promise<void> {
	const headers = { ...json, Authorization: `Bearer ${secret}` };
	await forms.fetch(`/api/responses/${id}/progress`, {
		method: "POST",
		headers,
		body: JSON.stringify({ answer: { question: "count", value: 3, activeMs: 10 } }),
	});
	const done = await forms.fetch(`/api/responses/${id}/complete`, {
		method: "POST",
		headers,
		body: "{}",
	});
	expect(done.status).toBe(200);
}

async function row<T>(sql: string, value: string): Promise<T | null> {
	return forms.db.prepare(sql).bind(value).first<T>();
}

const responses = async (id: string) =>
	(await row<{ n: number }>("SELECT count(*) AS n FROM response WHERE form_id = ?", id))?.n;
const formOf = (id: string) =>
	row<{ definition_hash: string; entry_generation: number }>(
		"SELECT definition_hash, entry_generation FROM form WHERE id = ?",
		id,
	);

describe("deleting every response", () => {
	it("is refused when more arrived than the page showed, and nothing goes", async () => {
		const id = await bringIn();
		await start(id);
		await start(id);
		const refused = await call("DELETE", `forms/${id}/responses`, { shown: 1 });
		expect(refused.status).toBe(409);
		expect(((await refused.json()) as { error: string }).error).toContain("now holds 2 responses");
		expect(await responses(id)).toBe(2);
		expect((await call("DELETE", `forms/${id}/responses`, { shown: 2 })).status).toBe(200);
		expect(await responses(id)).toBe(0);
	});

	it("goes ahead for a request that names no number", async () => {
		const id = await bringIn();
		await start(id);
		expect((await call("DELETE", `forms/${id}/responses`)).status).toBe(200);
		expect(await responses(id)).toBe(0);
	});
});

describe("deleting a form", () => {
	it("is refused when more responses arrived than the page showed", async () => {
		const id = await bringIn();
		await start(id);
		const refused = await call("DELETE", `forms/${id}`, { confirm: id, shown: 0 });
		expect(refused.status).toBe(409);
		expect(await responses(id)).toBe(1);
		expect(await formOf(id)).not.toBeNull();
		expect((await call("DELETE", `forms/${id}`, { confirm: id, shown: 1 })).status).toBe(200);
		expect(await formOf(id)).toBeNull();
	});
});

describe("deleting one response", () => {
	it("is refused when it was shown unfinished and has been finished since", async () => {
		const id = await bringIn();
		const started = await start(id);
		await finish(started);
		const path = `forms/${id}/responses/${started.id}`;
		expect((await call("DELETE", path, { shown: "incomplete" })).status).toBe(409);
		expect(await responses(id)).toBe(1);
		expect((await call("DELETE", path, { shown: "complete" })).status).toBe(200);
		expect(await responses(id)).toBe(0);
	});

	it("deletes one still unfinished", async () => {
		const id = await bringIn();
		const started = await start(id);
		const path = `forms/${id}/responses/${started.id}`;
		expect((await call("DELETE", path, { shown: "incomplete" })).status).toBe(200);
		expect(await responses(id)).toBe(0);
	});
});

describe("issuing a private link", () => {
	it("is refused from a page that showed an earlier entry, and the newer link stays", async () => {
		const id = await bringIn();
		const shown = (await formOf(id))?.entry_generation;
		const first = await call("POST", `forms/${id}/entry`, { action: "issue", generation: shown });
		expect(first.status).toBe(200);
		const second = await call("POST", `forms/${id}/entry`, { action: "issue", generation: shown });
		expect(second.status).toBe(409);
		expect((await formOf(id))?.entry_generation).toBe((shown ?? 0) + 1);
		// Closing the link is never held back.
		const revoke = await call("POST", `forms/${id}/entry`, {
			action: "revoke",
			generation: shown,
		});
		expect(revoke.status).toBe(200);
	});
});

describe("saving over a definition that changed since the page was opened", () => {
	it("is refused for the contact line and for a replacing definition", async () => {
		const id = await bringIn();
		const shown = (await formOf(id))?.definition_hash;
		const newer = plantForm(id, "Reworded since");
		expect((await call("POST", `forms/${id}/definition`, { definition: newer })).status).toBe(200);
		const current = (await formOf(id))?.definition_hash;

		const line = { name: "Somebody Else", contact: "else@example.org" };
		expect((await call("POST", `forms/${id}/controller`, { ...line, shown })).status).toBe(409);
		const replaced = await call("POST", `forms/${id}/definition`, {
			definition: plantForm(id, "From an older preview"),
			shown,
		});
		expect(replaced.status).toBe(409);
		expect((await formOf(id))?.definition_hash).toBe(current);

		const saved = await call("POST", `forms/${id}/controller`, { ...line, shown: current });
		expect(saved.status).toBe(200);
	});
});
