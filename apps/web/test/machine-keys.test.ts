import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { as, signUp } from "./accounts";
import { type Forms, startForms } from "./forms-worker";
import { plantForm } from "./made-up";

/**
 * Machine keys: a form's owner issues a read-only token for exactly that form, code reads the
 * form's definition and its versioned responses export with it, and nothing else in the world
 * changes for anyone. These tests run the whole app in workerd, with a migrated database and
 * no network.
 */

let forms: Forms;
let owner: string;
let stranger: string;

const FORM = "machine-plants";
const OTHER = "machine-other";

beforeAll(async () => {
	forms = await startForms();
	owner = await signUp(forms);
	stranger = await signUp(forms);
	for (const id of [FORM, OTHER]) {
		const created = await forms.fetch(
			"/api/owner/forms",
			as(owner, { method: "POST", body: JSON.stringify({ definition: plantForm(id) }) }),
		);
		expect(created.status).toBe(201);
		await forms.fetch(
			`/api/owner/forms/${id}/state`,
			as(owner, { method: "POST", body: JSON.stringify({ state: "open" }) }),
		);
	}
	// One answered response, so the export has a row.
	const started = await forms.fetch(`/api/forms/${FORM}/responses`, {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ device: "desk" }),
	});
	expect(started.status).toBe(201);
});
afterAll(() => forms.dispose());

interface Issued {
	id: string;
	token: string;
	prefix: string;
	createdAt: number;
}

async function issue(cookie = owner, form = FORM): Promise<Response> {
	return forms.fetch(`/api/owner/forms/${form}/machine-keys`, as(cookie, { method: "POST" }));
}

function machineGet(path: string, token?: string): Promise<Response> {
	return forms.fetch(path, {
		headers: token ? { Authorization: `Bearer ${token}` } : {},
	});
}

describe("issuing a machine key", () => {
	it("lets the owner issue one for their form, shown exactly once", async () => {
		const response = await issue();
		expect(response.status).toBe(201);
		const issued = (await response.json()) as Issued;
		expect(issued.token).toMatch(/^gwf_[A-Za-z0-9_-]{43}$/);
		expect(issued.prefix).toBe(issued.token.slice(0, 12));
		// The token is not in the list answer, nor anywhere in the database.
		const list = await forms.fetch(`/api/owner/forms/${FORM}/machine-keys`, as(owner));
		const keys = ((await list.json()) as { keys: Array<Record<string, unknown>> }).keys;
		const mine = keys.find((key) => key.id === issued.id);
		expect(mine).toMatchObject({ prefix: issued.prefix, revokedAt: null });
		expect(JSON.stringify(keys)).not.toContain(issued.token);
		const row = await forms.db
			.prepare("SELECT * FROM machine_key WHERE id = ?")
			.bind(issued.id)
			.first<Record<string, unknown>>();
		expect(row).toBeTruthy();
		expect(JSON.stringify(row)).not.toContain(issued.token);
	});

	it("is not found for another account, exactly as a missing form is", async () => {
		const before = await forms.db
			.prepare("SELECT count(*) AS n FROM machine_key")
			.first<{ n: number }>();
		const baseline = before?.n ?? 0;
		const missing = await issue(owner, "no-such-form");
		expect(missing.status).toBe(404);
		const expected = await missing.text();
		for (const cookie of [stranger, ""]) {
			const response = await issue(cookie);
			expect(response.status).toBe(404);
			expect(await response.text()).toBe(expected);
		}
		const after = await forms.db
			.prepare("SELECT count(*) AS n FROM machine_key")
			.first<{ n: number }>();
		expect(after?.n).toBe(baseline, "no key was created by a stranger's or nobody's ask");
	});

	it("is refused without the app's own origin, as every changing owner POST is", async () => {
		const response = await forms.fetch(`/api/owner/forms/${FORM}/machine-keys`, {
			method: "POST",
			headers: { Cookie: owner, Origin: "https://evil.example" },
		});
		expect(response.status).toBe(404);
	});
});

describe("reading with a machine key", () => {
	let issued: Issued;

	beforeAll(async () => {
		const response = await issue();
		expect(response.status).toBe(201);
		issued = (await response.json()) as Issued;
	});

	it("reads the exact definition and state of its form", async () => {
		const response = await machineGet(`/api/machine/forms/${FORM}/definition`, issued.token);
		expect(response.status).toBe(200);
		const body = (await response.json()) as {
			id: string;
			state: string;
			definitionHash: string;
			definition: { id: string; title: string };
		};
		expect(body.id).toBe(FORM);
		expect(body.state).toBe("open");
		expect(body.definition.id).toBe(FORM);
		expect(body.definition.title).toBe("Plants at home");
		expect(body.definitionHash).toMatch(/^[0-9a-f]{64}$/);
	});

	it("reads the same responses export bytes as the owner's export", async () => {
		const machine = await machineGet(
			`/api/machine/forms/${FORM}/export/responses.csv`,
			issued.token,
		);
		expect(machine.status).toBe(200);
		const owned = await forms.fetch(`/api/owner/forms/${FORM}/export/responses.csv`, as(owner));
		expect(owned.status).toBe(200);
		expect(await machine.text()).toBe(await owned.text());
	});

	it("honours the export's version gate exactly as the owner's does", async () => {
		const machine = await machineGet(
			`/api/machine/forms/${FORM}/export/responses.csv?v=no-such-version`,
			issued.token,
		);
		const owned = await forms.fetch(
			`/api/owner/forms/${FORM}/export/responses.csv?v=no-such-version`,
			as(owner),
		);
		expect(machine.status).toBe(owned.status);
		expect(await machine.text()).toBe(await owned.text());
	});

	it("cannot read another form of the same owner", async () => {
		for (const path of ["definition", "export/responses.csv"]) {
			const response = await machineGet(`/api/machine/forms/${OTHER}/${path}`, issued.token);
			expect(response.status).toBe(404);
		}
	});

	it("cannot read with no token, a wrong one, or a stranger's form id", async () => {
		const path = `/api/machine/forms/${FORM}/definition`;
		expect((await machineGet(path)).status).toBe(404);
		expect((await machineGet(path, "gwf_0000000000000000000000000000000000000000000")).status).toBe(
			404,
		);
		expect((await machineGet(path, "not-a-machine-token")).status).toBe(404);
		// And every one of those answers is the same bytes, so nothing says what exists.
		const missing = await machineGet(`/api/machine/forms/no-such-form/definition`, issued.token);
		expect(await machineGet(path).then((r) => r.text())).toBe(await missing.text());
	});

	it("offers no detached part and no mutation of any kind", async () => {
		// The detached export is an owner-only address; the machine side does not have it at all.
		expect(
			(await machineGet(`/api/machine/forms/${FORM}/export/detached.csv`, issued.token)).status,
		).toBe(404);
		expect(
			(await machineGet(`/api/machine/forms/${FORM}/export/codebook.csv`, issued.token)).status,
		).toBe(404);
		// Writes on the machine addresses do not exist, whatever method is tried.
		for (const method of ["POST", "DELETE"]) {
			const response = await forms.fetch(`/api/machine/forms/${FORM}/definition`, {
				method,
				headers: { Authorization: `Bearer ${issued.token}` },
			});
			expect(response.status).toBe(404);
		}
		// The token is no response secret either: the respondent's write addresses refuse it.
		const started = await forms.fetch(`/api/forms/${FORM}/responses`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ device: "desk" }),
		});
		const { id } = (await started.json()) as { id: string };
		const progress = await forms.fetch(`/api/responses/${id}/progress`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Authorization: `Bearer ${issued.token}`,
			},
			body: JSON.stringify({ position: "you" }),
		});
		expect(progress.status).not.toBe(200);
		const removed = await forms.fetch(`/api/responses/${id}`, {
			method: "DELETE",
			headers: { Authorization: `Bearer ${issued.token}` },
		});
		expect(removed.status).not.toBe(200);
	});
});

describe("revoking a machine key", () => {
	it("cuts reads with the answer that revokes it", async () => {
		const response = await issue();
		const issued = (await response.json()) as Issued;
		const before = await machineGet(`/api/machine/forms/${FORM}/definition`, issued.token);
		expect(before.status).toBe(200);
		const revoked = await forms.fetch(
			`/api/owner/forms/${FORM}/machine-keys/${issued.id}`,
			as(owner, { method: "DELETE" }),
		);
		expect(revoked.status).toBe(200);
		const after = await machineGet(`/api/machine/forms/${FORM}/definition`, issued.token);
		expect(after.status).toBe(404);
		// And the list says so, without the token.
		const list = await forms.fetch(`/api/owner/forms/${FORM}/machine-keys`, as(owner));
		const keys = ((await list.json()) as { keys: Array<{ id: string; revokedAt: number | null }> })
			.keys;
		expect(keys.find((key) => key.id === issued.id)?.revokedAt).not.toBeNull();
	});

	it("is not found for another account and does not revoke", async () => {
		const response = await issue();
		const issued = (await response.json()) as Issued;
		const missing = await forms.fetch(
			`/api/owner/forms/no-such-form/machine-keys/${issued.id}`,
			as(owner, { method: "DELETE" }),
		);
		const expected = await missing.text();
		for (const cookie of [stranger, ""]) {
			const attempt = await forms.fetch(
				`/api/owner/forms/${FORM}/machine-keys/${issued.id}`,
				as(cookie, { method: "DELETE" }),
			);
			expect(attempt.status).toBe(404);
			expect(await attempt.text()).toBe(expected);
		}
		const still = await machineGet(`/api/machine/forms/${FORM}/definition`, issued.token);
		expect(still.status).toBe(200, "the key still reads: nobody but the owner revoked nothing");
	});

	it("cannot be guessed by id from another form of the same owner", async () => {
		const response = await issue();
		const issued = (await response.json()) as Issued;
		const attempt = await forms.fetch(
			`/api/owner/forms/${OTHER}/machine-keys/${issued.id}`,
			as(owner, { method: "DELETE" }),
		);
		expect(attempt.status).toBe(404);
		const still = await machineGet(`/api/machine/forms/${FORM}/definition`, issued.token);
		expect(still.status).toBe(200);
	});
});
