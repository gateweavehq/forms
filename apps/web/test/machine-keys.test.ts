import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { as, ORIGIN, signUp } from "./accounts";
import { type Forms, startForms } from "./forms-worker";
import { plantForm } from "./made-up";
import { serverFn } from "./server-fn";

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
		expect(after?.n).toBe(baseline);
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

	it("exports a real historical version byte-identically, and not the current one", async () => {
		// A form with two real versions: the second rewords one question, so the standard CSV
		// bytes differ. A gate that ignores the asked version fails this test, not passes it.
		const HIST = "machine-history";
		const first = plantForm(HIST);
		const created = await forms.fetch(
			"/api/owner/forms",
			as(owner, { method: "POST", body: JSON.stringify({ definition: first }) }),
		);
		expect(created.status).toBe(201);
		await forms.fetch(
			`/api/owner/forms/${HIST}/state`,
			as(owner, { method: "POST", body: JSON.stringify({ state: "open" }) }),
		);
		const started = await forms.fetch(`/api/forms/${HIST}/responses`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ device: "desk" }),
		});
		expect(started.status).toBe(201);
		// The second version drops one room option, so its standard export has one column fewer:
		// bytes that a gate reading the wrong version cannot reproduce.
		const second = structuredClone(first) as ReturnType<typeof plantForm>;
		const you = second.sections[0] as {
			questions: Array<{ id: string; options?: Array<{ id: string }> }>;
		};
		const rooms = you.questions.find((q) => q.id === "rooms");
		if (!rooms?.options) throw new Error("fixture drifted");
		rooms.options = rooms.options.filter((option) => option.id !== "bath");
		expect(
			(
				await forms.fetch(
					`/api/owner/forms/${HIST}/definition`,
					as(owner, { method: "POST", body: JSON.stringify({ definition: second }) }),
				)
			).status,
		).toBe(200);
		const versions = await forms.db
			.prepare("SELECT hash FROM definition WHERE form_id = ? ORDER BY rowid")
			.bind(HIST)
			.all();
		const hashes = versions.results.map((row: Record<string, unknown>) =>
			String((row as { hash: string }).hash),
		);
		expect(hashes.length).toBe(2);

		const keyResponse = await forms.fetch(
			`/api/owner/forms/${HIST}/machine-keys`,
			as(owner, { method: "POST" }),
		);
		const key = (await keyResponse.json()) as Issued;
		const exportAt = async (suffix: string) => {
			const machine = await machineGet(
				`/api/machine/forms/${HIST}/export/responses.csv${suffix}`,
				key.token,
			);
			const owned = await forms.fetch(
				`/api/owner/forms/${HIST}/export/responses.csv${suffix}`,
				as(owner),
			);
			expect(machine.status).toBe(200);
			const machineBytes = await machine.text();
			expect(machineBytes).toBe(await owned.text());
			return machineBytes;
		};
		const historical = await exportAt(`?v=${hashes[0]}`);
		const current = await exportAt("");
		// The two versions' standard bytes are distinguishable, and the gate picked correctly.
		expect(historical).toContain("rooms.bath");
		expect(current).not.toContain("rooms.bath");
		expect(historical).not.toBe(current);
		// An unknown version falls back to current, exactly as the owner's does.
		const unknown = await exportAt(`?v=${"0".repeat(64)}`);
		expect(unknown).toBe(current);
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
		expect(still.status).toBe(200);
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

/**
 * A legitimately seeded form and machine key, straight into the database: a valid stored
 * definition (the made-up plant form, hashed as the app hashes it), its owner and form rows,
 * and a key whose seal and digest are exactly what issuance computes. Deterministic, so the
 * same rows can seed two deployments for a control comparison.
 */
async function seedMachineKey(
	db: Forms["db"],
	formId: string,
): Promise<{ token: string; keyId: string }> {
	const token = "gwf_seededsynthetictoken0000000000000000000000".slice(0, 47);
	const keyId = `seeded-key-${formId}`;
	const hmacKey = await crypto.subtle.importKey(
		"raw",
		new TextEncoder().encode(token),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	);
	const signature = await crypto.subtle.sign(
		"HMAC",
		hmacKey,
		new TextEncoder().encode(`gateweave-forms machine ${keyId}`),
	);
	const seal = btoa(String.fromCharCode(...new Uint8Array(signature)))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replaceAll("=", "");
	const hex = (bytes: ArrayBuffer) =>
		Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
	const digest = hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token)));
	const json = JSON.stringify(plantForm(formId));
	const hash = hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(json)));
	await db
		.prepare(
			`INSERT INTO user (id, name, email) VALUES ('seeded-owner-${formId}', 'Seeded', 'seeded-${formId}@example.test')`,
		)
		.run();
	await db
		.prepare("INSERT INTO definition (hash, form_id, json) VALUES (?, ?, ?)")
		.bind(hash, formId, json)
		.run();
	await db
		.prepare(
			`INSERT INTO form (id, owner_id, title, state, definition_hash, created_at, updated_at)
			VALUES (?, 'seeded-owner-${formId}', 'Seeded', 'open', ?, 1, 1)`,
		)
		.bind(formId, hash)
		.run();
	await db
		.prepare(
			`INSERT INTO machine_key (id, form_id, owner_id, digest, seal, prefix, created_at)
			VALUES (?, ?, 'seeded-owner-${formId}', ?, ?, ?, 1)`,
		)
		.bind(keyId, formId, digest, seal, token.slice(0, 12))
		.run();
	const inDatabase = await db
		.prepare("SELECT count(*) AS n FROM machine_key WHERE id = ?")
		.bind(keyId)
		.first<{ n: number }>();
	expect(inDatabase?.n).toBe(1);
	return { token, keyId };
}

describe("the owner origin pin", () => {
	it("serves machine reads only on the owner origin in a single-origin deployment", async () => {
		const response = await issue();
		const issued = (await response.json()) as Issued;
		const path = `/api/machine/forms/${FORM}/definition`;
		const headers = { Authorization: `Bearer ${issued.token}` };
		// The configured owner origin answers; anything else the Worker may be reached at does not.
		expect((await machineGet(path, issued.token)).status).toBe(200);
		for (const host of ["https://forms-workers-dev.example.test", "https://evil.example"]) {
			const foreign = await forms.fetch(`${host}${path}`, { headers });
			expect(foreign.status).toBe(404);
		}
		// The router genuinely accepts a differently cased static prefix (the action and form
		// suffix are untouched): on the owner origin the same key reads through it, which is
		// exactly why the pin lives inside the route and not on a raw prefix.
		const uppercased = `/API/MACHINE/forms/${FORM}/definition`;
		const own = await forms.fetch(`${ORIGIN}${uppercased}`, { headers });
		expect(own.status).toBe(200);
		// A legitimate token on a foreign host reads nothing, whatever accepted spelling it uses.
		for (const spelling of [path, uppercased]) {
			const foreign = await forms.fetch(`https://evil.example${spelling}`, { headers });
			expect(foreign.status).not.toBe(200);
		}
	});

	it("serves nothing anywhere when no canonical owner origin is configured", async () => {
		// An address that is not https names no owner origin at all. The seed is a legitimate one — valid stored definition, correct seal
		// and digest — and the control instance proves the very same rows are readable when
		// the canonical origin is configured.
		const unpinned = await startForms({ settings: { BETTER_AUTH_URL: "http://forms.test" } });
		const pinned = await startForms();
		try {
			const seeded = await seedMachineKey(unpinned.db, "seeded-form");
			const control = await seedMachineKey(pinned.db, "seeded-form");
			expect(control.token).toBe(seeded.token);

			const path = "/api/machine/forms/seeded-form/definition";
			const headers = { Authorization: `Bearer ${control.token}` };
			const readable = await pinned.fetch(`${ORIGIN}${path}`, { headers });
			expect(readable.status).toBe(200);
			expect(((await readable.json()) as { id: string }).id).toBe("seeded-form");

			expect((await unpinned.fetch(`${ORIGIN}${path}`, { headers })).status).toBe(404);
			expect((await unpinned.fetch(`https://evil.example${path}`, { headers })).status).toBe(404);
		} finally {
			await unpinned.dispose();
			await pinned.dispose();
		}
	});

	it("reads on the owner origin when the setting ends in a slash", async () => {
		const slash = await startForms({ settings: { BETTER_AUTH_URL: "https://forms.test/" } });
		try {
			const seeded = await seedMachineKey(slash.db, "seeded-form");
			const headers = { Authorization: `Bearer ${seeded.token}` };
			const path = "/api/machine/forms/seeded-form/definition";
			expect((await slash.fetch(`${ORIGIN}${path}`, { headers })).status).toBe(200);
			expect((await slash.fetch(`https://evil.example${path}`, { headers })).status).toBe(404);
		} finally {
			await slash.dispose();
		}
	});

	it("issues no key while no address would accept it, and says why", async () => {
		const unset = await startForms({ settings: { BETTER_AUTH_URL: "" } });
		try {
			const cookie = await signUp(unset);
			const created = await unset.fetch(
				"/api/owner/forms",
				as(cookie, { method: "POST", body: JSON.stringify({ definition: plantForm("unset") }) }),
			);
			expect(created.status).toBe(201);
			const refused = await unset.fetch(
				"/api/owner/forms/unset/machine-keys",
				as(cookie, { method: "POST" }),
			);
			expect(refused.status).toBe(409);
			expect(((await refused.json()) as { error: string }).error).toContain("BETTER_AUTH_URL");
		} finally {
			await unset.dispose();
		}
	});

	it("serves machine reads on neither the respondent origin nor a foreign one in a split deployment", async () => {
		const split = await startForms({
			settings: { FORMS_RESPONDENT_ORIGIN: "https://respond.test" },
		});
		try {
			const cookie = await signUp(split);
			const created = await split.fetch(
				"/api/owner/forms",
				as(cookie, {
					method: "POST",
					body: JSON.stringify({ definition: plantForm("split-plants") }),
				}),
			);
			expect(created.status).toBe(201);
			const keyResponse = await split.fetch(
				"/api/owner/forms/split-plants/machine-keys",
				as(cookie, { method: "POST" }),
			);
			expect(keyResponse.status).toBe(201);
			const key = (await keyResponse.json()) as Issued;
			const headers = { Authorization: `Bearer ${key.token}` };
			const path = "/api/machine/forms/split-plants/definition";
			// The owner origin answers, the respondent origin and any other do not.
			expect((await split.fetch(`https://forms.test${path}`, { headers })).status).toBe(200);
			expect((await split.fetch(`https://respond.test${path}`, { headers })).status).toBe(404);
			expect((await split.fetch(`https://foreign.example${path}`, { headers })).status).toBe(404);
		} finally {
			await split.dispose();
		}
	});
});

describe("the keys on the form's Settings page", () => {
	const settings = (cookie: string) => forms.fetch(`/forms/${OTHER}/settings`, as(cookie));

	it("lists each key that works, and not one that was ended", async () => {
		const kept = (await (await issue(owner, OTHER)).json()) as Issued;
		const ended = (await (await issue(owner, OTHER)).json()) as Issued;
		const before = await (await settings(owner)).text();
		expect(before).toContain(`Key ${kept.prefix}`);
		expect(before).toContain(`Key ${ended.prefix}`);
		expect(before).not.toContain(kept.token);

		const revoked = await forms.fetch(
			`/api/owner/forms/${OTHER}/machine-keys/${ended.id}`,
			as(owner, { method: "DELETE" }),
		);
		expect(revoked.status).toBe(200);
		const after = await (await settings(owner)).text();
		expect(after).toContain(`Key ${kept.prefix}`);
		expect(after).not.toContain(ended.prefix);
		// The key that stayed still reads.
		const path = `/api/machine/forms/${OTHER}/definition`;
		expect((await machineGet(path, kept.token)).status).toBe(200);
		expect((await machineGet(path, ended.token)).status).toBe(404);
	});

	it("shows another account none of them", async () => {
		const issued = (await (await issue(owner, OTHER)).json()) as Issued;
		expect(await (await settings(stranger)).text()).not.toContain(issued.prefix);
		const asked = await serverFn(forms, "getFormKeys", stranger, OTHER);
		expect(await asked.text()).not.toContain(issued.prefix);
		const own = await serverFn(forms, "getFormKeys", owner, OTHER);
		expect(await own.text()).toContain(issued.prefix);
	});
});
