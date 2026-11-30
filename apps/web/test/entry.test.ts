import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomToken, sealEntry } from "../src/server/secret";
import {
	entryStatements,
	keepApartLeaseStatement,
	keepApartStatement,
	type Statement,
	startStatements,
} from "../src/server/statements";
import { as, signUp } from "./accounts";
import { type Forms, startForms } from "./forms-worker";
import { shortFeedback } from "./short-feedback";

let forms: Forms;
let cookie: string;
let next = 0;
beforeAll(async () => {
	forms = await startForms({ settings: { FORMS_PRIVATE_ENTRY: "1" } });
	cookie = await signUp(forms);
});
afterAll(() => forms.dispose());

async function create(target = forms, ownerCookie = cookie) {
	const id = `r1-feedback-${++next}`;
	expect(
		(
			await target.fetch(
				"/api/owner/forms",
				as(ownerCookie, {
					method: "POST",
					body: JSON.stringify({ definition: shortFeedback(id) }),
				}),
			)
		).status,
	).toBe(201);
	expect(
		(
			await target.fetch(
				`/api/owner/forms/${id}/state`,
				as(ownerCookie, { method: "POST", body: JSON.stringify({ state: "open" }) }),
			)
		).status,
	).toBe(200);
	return id;
}

async function issue(id: string) {
	const response = await forms.fetch(
		`/api/owner/forms/${id}/entry`,
		as(cookie, {
			method: "POST",
			body: JSON.stringify({ action: "issue" }),
		}),
	);
	expect(response.status).toBe(200);
	const { link } = (await response.json()) as { link: string };
	const [entry, hash, generation, contact] = new URL(link).hash.slice(1).split(".");
	expect(Boolean(entry && hash && generation && contact)).toBe(true);
	return {
		entry: entry ?? "",
		hash: hash ?? "",
		generation: generation ?? "",
		contact: contact ?? "",
	};
}

const body = JSON.stringify({ device: "phone" });
const json = { "Content-Type": "application/json" };
function start(id: string, share?: { entry: string; hash: string }) {
	return forms.fetch(`/api/forms/${id}/responses`, {
		method: "POST",
		headers: {
			...json,
			...(share ? { Authorization: `Bearer ${share.entry}`, "X-Form-Version": share.hash } : {}),
		},
		body,
	});
}
function contact(id: string, share: Awaited<ReturnType<typeof issue>>) {
	return forms.fetch(`/api/forms/${id}/detached`, {
		method: "POST",
		headers: {
			...json,
			Authorization: `Bearer ${share.contact}`,
			"X-Detached-Version": share.hash,
			"X-Detached-Generation": share.generation,
		},
		body: JSON.stringify({ answers: { contact: "reader@example.test" } }),
	});
}
async function count(table: string, column: string, id: string) {
	const row = await forms.db
		.prepare(`SELECT count(*) AS n FROM ${table} WHERE ${column} = ?`)
		.bind(id)
		.first<{ n: number }>();
	return row?.n ?? 0;
}
async function run(statements: Statement[]) {
	return (
		await forms.db.batch(statements.map(({ sql, params }) => forms.db.prepare(sql).bind(...params)))
	).map((result: { meta: { changes: number } }) => result.meta.changes);
}

it("stops new private entry on a rollback baseline and keeps existing private forms protected", async () => {
	const baseline = await startForms();
	try {
		const ownerCookie = await signUp(baseline);
		const id = await create(baseline, ownerCookie);
		const change = (action: string) =>
			baseline.fetch(
				`/api/owner/forms/${id}/entry`,
				as(ownerCookie, { method: "POST", body: JSON.stringify({ action }) }),
			);
		const settings = () => baseline.fetch(`/forms/${id}/settings`, as(ownerCookie));
		const openSettings = await settings();
		expect(openSettings.status).toBe(200);
		expect((await openSettings.text()).includes("Issue or rotate private link")).toBe(false);
		expect((await change("issue")).status).toBe(409);
		expect((await change("revoke")).status).toBe(409);
		const row = await baseline.db
			.prepare("SELECT entry_mode, entry_generation, definition_hash FROM form WHERE id = ?")
			.bind(id)
			.first<{ entry_mode: string; entry_generation: number; definition_hash: string }>();
		expect(row).toMatchObject({ entry_mode: "open", entry_generation: 0 });
		if (!row) throw new Error("Expected the synthetic form to exist");
		// The database remains at the upgraded version when the Worker rolls back. Seed the
		// state a newer deployment would have persisted while activation was enabled there.
		const token = randomToken(32);
		await baseline.db
			.prepare(
				"UPDATE form SET entry_mode = ?, entry_generation = ?, entry_seal = ?, entry_expires_at = ? WHERE id = ?",
			)
			.bind("by-link", 1, await sealEntry(id, 1, token), Date.now() + 60_000, id)
			.run();
		const protectedSettings = await settings();
		expect(protectedSettings.status).toBe(200);
		expect((await protectedSettings.text()).includes("Issue or rotate private link")).toBe(true);
		const barePage = await baseline.fetch(`/f/${id}`);
		expect((await barePage.text()).includes(shortFeedback(id).title)).toBe(false);
		expect((await baseline.fetch(`/api/forms/${id}/entry`)).status).toBe(404);
		const started = await baseline.fetch(`/api/forms/${id}/responses`, {
			method: "POST",
			headers: { ...json, Authorization: `Bearer ${token}`, "X-Form-Version": row.definition_hash },
			body,
		});
		expect(started.status).toBe(201);
		const response = (await started.json()) as { id: string; secret: string };
		expect((await change("revoke")).status).toBe(200);
		const privateDetails = await baseline.fetch(`/api/responses/${response.id}/disclosures`, {
			headers: { Authorization: `Bearer ${response.secret}` },
		});
		expect(privateDetails.status).toBe(200);
		expect((await change("issue")).status).toBe(200);
	} finally {
		await baseline.dispose();
	}
});

describe("FRM-8 R1a short feedback through the existing definition and response path", () => {
	it("accepts a choice, short feedback and optional detached contact on an open form", async () => {
		const id = await create();
		const started = await start(id);
		expect(started.status).toBe(201);
		const { id: responseId, secret } = (await started.json()) as { id: string; secret: string };
		for (const [question, value] of [
			["rating", { option: "good" }],
			["note", "More plants"],
		] as const) {
			expect(
				(
					await forms.fetch(`/api/responses/${responseId}/progress`, {
						method: "POST",
						headers: { ...json, Authorization: `Bearer ${secret}` },
						body: JSON.stringify({ answer: { question, value, activeMs: 300 } }),
					})
				).status,
			).toBe(200);
		}
		expect(
			(
				await forms.fetch(`/api/responses/${responseId}/complete`, {
					method: "POST",
					headers: { ...json, Authorization: `Bearer ${secret}` },
					body: "{}",
				})
			).status,
		).toBe(200);
		expect(
			(
				await forms.fetch(`/api/forms/${id}/detached`, {
					method: "POST",
					headers: json,
					body: JSON.stringify({ answers: { contact: "reader@example.test" } }),
				})
			).status,
		).toBe(201);
		expect(await count("detached_answer", "form_id", id)).toBe(1);
	});
});

describe("FRM-8 R1b private entry and pinned responses", () => {
	it("keeps HTML and direct APIs generic, binds scope, and lets a response resume and withdraw after rotation", async () => {
		const id = await create();
		const other = await create();
		const first = await issue(id);
		await issue(other);
		for (const path of [`/f/${id}`, `/f/${id}/consent`, `/f/${id}/stored`, `/f/${id}/r/missing`]) {
			const html = await (await forms.fetch(path)).text();
			expect(html.includes("Made-up quick feedback")).toBe(false);
			expect(html.includes("Made-up Feedback Team")).toBe(false);
			expect(html.includes("How was the visit?")).toBe(false);
		}
		for (const path of [
			`/api/forms/${id}/entry`,
			`/api/forms/${id}/disclosures`,
			`/api/forms/${id}/disclosures?v=${first.hash}`,
			`/api/forms/${id}/entry?token=${encodeURIComponent(first.entry)}`,
		]) {
			expect((await forms.fetch(path)).status).toBe(404);
		}
		expect((await start(id)).status).toBe(404);
		expect((await start(other, first)).status).toBe(404);
		expect(
			(
				await forms.fetch(`/api/forms/${id}/entry`, {
					headers: { Authorization: `Bearer ${first.entry}` },
				})
			).status,
		).toBe(200);
		const started = await start(id, first);
		expect(started.status).toBe(201);
		const response = (await started.json()) as { id: string; secret: string };
		await issue(id);
		expect((await start(id, first)).status).toBe(404);
		const privateRead = await forms.fetch(`/api/responses/${response.id}`, {
			headers: { Authorization: `Bearer ${response.secret}`, "X-Definition": "1" },
		});
		expect(privateRead.status).toBe(200);
		const pinned = (await privateRead.json()) as { definition: { title: string } };
		expect(pinned.definition.title).toBe("Made-up quick feedback");
		expect(
			(
				await forms.fetch(`/api/responses/${response.id}/disclosures`, {
					headers: { Authorization: `Bearer ${response.secret}` },
				})
			).status,
		).toBe(200);
		expect(
			(
				await forms.fetch(`/api/responses/${response.id}`, {
					method: "DELETE",
					headers: { Authorization: `Bearer ${response.secret}` },
				})
			).status,
		).toBe(200);
	});

	it("allows detached contact during a live grant and refuses it after revocation", async () => {
		const id = await create();
		const share = await issue(id);
		const started = await start(id, share);
		expect(started.status).toBe(201);
		const wrongScope = await forms.fetch(`/api/forms/${id}/detached`, {
			method: "POST",
			headers: {
				...json,
				Authorization: `Bearer ${share.contact}`,
				"X-Detached-Version": "0".repeat(64),
				"X-Detached-Generation": share.generation,
			},
			body: JSON.stringify({ answers: { contact: "reader@example.test" } }),
		});
		expect(wrongScope.status).toBe(404);
		expect((await contact(id, share)).status).toBe(201);
		expect(
			(
				await forms.fetch(
					`/api/owner/forms/${id}/entry`,
					as(cookie, { method: "POST", body: JSON.stringify({ action: "revoke" }) }),
				)
			).status,
		).toBe(200);
		expect((await start(id, share)).status).toBe(404);
		const mode = await forms.db
			.prepare("SELECT entry_mode AS mode FROM form WHERE id = ?")
			.bind(id)
			.first<{ mode: string }>();
		expect(mode?.mode).toBe("by-link");
		expect(
			(
				await forms.fetch(`/api/forms/${id}/detached`, {
					method: "POST",
					headers: json,
					body: JSON.stringify({ answers: { contact: "reader@example.test" } }),
				})
			).status,
		).toBe(404);
		expect((await contact(id, share)).status).toBe(404);
		expect(await count("detached_answer", "form_id", id)).toBe(1);
	});

	it("keeps the original private disclosures and withdrawal when an open entry form becomes by-link", async () => {
		const id = await create();
		const started = await start(id);
		const response = (await started.json()) as { id: string; secret: string };
		await issue(id);
		const privateRead = await forms.fetch(`/api/responses/${response.id}`, {
			headers: {
				Authorization: `Bearer ${response.secret}`,
				"X-Definition": "1",
			},
		});
		expect(privateRead.status).toBe(200);
		expect(((await privateRead.json()) as { definition: { title: string } }).definition.title).toBe(
			"Made-up quick feedback",
		);
		expect(
			(
				await forms.fetch(`/api/responses/${response.id}/disclosures`, {
					headers: {
						Authorization: `Bearer ${response.secret}`,
					},
				})
			).status,
		).toBe(200);
		expect(
			(
				await forms.fetch(`/api/responses/${response.id}`, {
					method: "DELETE",
					headers: {
						Authorization: `Bearer ${response.secret}`,
					},
				})
			).status,
		).toBe(200);
	});

	it("binds start and disclosure to the reviewed wording and keeps private history after opening", async () => {
		const id = await create();
		const old = await issue(id);
		const started = await start(id, old);
		const response = (await started.json()) as { id: string; secret: string };
		const replaced = await forms.fetch(
			`/api/owner/forms/${id}/definition`,
			as(cookie, {
				method: "POST",
				body: JSON.stringify({
					definition: {
						...shortFeedback(id),
						title: "Made-up revised feedback",
					},
				}),
			}),
		);
		expect(replaced.status).toBe(200);
		expect((await start(id, old)).status).toBe(404);
		const pinned = await forms.fetch(`/api/responses/${response.id}`, {
			headers: {
				Authorization: `Bearer ${response.secret}`,
				"X-Definition": "1",
			},
		});
		expect(((await pinned.json()) as { definition: { title: string } }).definition.title).toBe(
			"Made-up quick feedback",
		);
		expect((await contact(id, old)).status).toBe(404);
		const fresh = await issue(id);
		expect((await start(id, { ...fresh, hash: old.hash })).status).toBe(404);
		expect((await start(id, fresh)).status).toBe(201);
		expect((await contact(id, fresh)).status).toBe(201);
		const historical = `/api/forms/${id}/disclosures?v=${old.hash}`;
		expect(
			(await forms.fetch(historical, { headers: { Authorization: `Bearer ${fresh.entry}` } }))
				.status,
		).toBe(404);
		expect(
			(
				await forms.fetch(
					`/api/owner/forms/${id}/entry`,
					as(cookie, { method: "POST", body: JSON.stringify({ action: "open" }) }),
				)
			).status,
		).toBe(200);
		expect((await forms.fetch(historical)).status).toBe(404);
		expect((await start(id, fresh)).status).toBe(404);
		expect((await contact(id, fresh)).status).toBe(404);
		expect((await start(id)).status).toBe(201);
		expect(
			(
				await forms.fetch(`/api/forms/${id}/detached`, {
					method: "POST",
					headers: { ...json, "X-Detached-Version": old.hash },
					body: JSON.stringify({ answers: { contact: "reader@example.test" } }),
				})
			).status,
		).toBe(404);
		expect(await (await forms.fetch(`/f/${id}/consent?v=${old.hash}`)).text()).not.toContain(
			"Made-up quick feedback",
		);
		expect(
			(
				await forms.fetch(`/api/responses/${response.id}/disclosures`, {
					headers: { Authorization: `Bearer ${response.secret}` },
				})
			).status,
		).toBe(200);
	});

	it("keeps an unissued historical revision private after a later revision is opened", async () => {
		const id = await create();
		await issue(id);
		async function replace(title: string) {
			const response = await forms.fetch(
				`/api/owner/forms/${id}/definition`,
				as(cookie, {
					method: "POST",
					body: JSON.stringify({ definition: { ...shortFeedback(id), title } }),
				}),
			);
			expect(response.status).toBe(200);
		}
		await replace("Private wording never shared");
		const row = await forms.db
			.prepare("SELECT definition_hash AS hash FROM form WHERE id = ?")
			.bind(id)
			.first<{ hash: string }>();
		const privateHash = row?.hash ?? "";
		expect(privateHash).toHaveLength(64);
		await replace("New public wording");
		const opened = await forms.fetch(
			`/api/owner/forms/${id}/entry`,
			as(cookie, { method: "POST", body: JSON.stringify({ action: "open" }) }),
		);
		expect(opened.status).toBe(200);
		expect((await forms.fetch(`/api/forms/${id}/disclosures?v=${privateHash}`)).status).toBe(404);
		expect(await (await forms.fetch(`/f/${id}/stored?v=${privateHash}`)).text()).not.toContain(
			"Private wording never shared",
		);
		expect(await (await forms.fetch(`/f/${id}`)).text()).toContain("New public wording");
	});

	it("refuses expired entry authority without blocking a response already started", async () => {
		const id = await create();
		const share = await issue(id);
		const started = await start(id, share);
		const response = (await started.json()) as { id: string; secret: string };
		await forms.db.prepare("UPDATE form SET entry_expires_at = 1 WHERE id = ?").bind(id).run();
		expect((await start(id, share)).status).toBe(404);
		expect((await contact(id, share)).status).toBe(404);
		expect(
			(
				await forms.fetch(`/api/responses/${response.id}`, {
					headers: {
						Authorization: `Bearer ${response.secret}`,
						"X-Definition": "1",
					},
				})
			).status,
		).toBe(200);
	});

	it("losing-order start and detached statements refuse a mode switch or removed authority", async () => {
		const id = await create();
		const hash = "f".repeat(64);
		const begin = startStatements({
			id: "losing-start",
			formId: id,
			hash,
			json: JSON.stringify(shortFeedback(id)),
			answersVersion: 1,
			seal: "seal",
			device: "phone",
			now: Date.now(),
		});
		const keep = keepApartStatement({
			id: 1234561,
			formId: id,
			answers: '{"contact":"reader@example.test"}',
		});
		const share = await issue(id);
		expect(await run(begin)).toEqual([0, 0]);
		expect(await count("definition", "hash", hash)).toBe(0);
		expect(await run([keep])).toEqual([0]);
		expect(await count("response", "id", "losing-start")).toBe(0);
		const row = await forms.db
			.prepare(`SELECT detached_capability.seal, form.entry_seal AS entrySeal,
				form.entry_expires_at AS entryExpiresAt FROM detached_capability
				INNER JOIN form ON form.id = detached_capability.form_id WHERE form.id = ?`)
			.bind(id)
			.first<{ seal: string; entrySeal: string; entryExpiresAt: number }>();
		const guarded = keepApartLeaseStatement({
			id: 1234562,
			formId: id,
			answers: '{"contact":"reader@example.test"}',
			hash: share.hash,
			generation: Number(share.generation),
			seal: row?.seal ?? "",
			entrySeal: row?.entrySeal ?? "",
			entryExpiresAt: row?.entryExpiresAt ?? 0,
		});
		await issue(id);
		expect(await run([guarded])).toEqual([0]);
		expect(await count("detached_answer", "form_id", id)).toBe(0);
	});

	it("gates closed protected forms before returning their state", async () => {
		const id = await create();
		const share = await issue(id);
		expect(
			(
				await forms.fetch(
					`/api/owner/forms/${id}/state`,
					as(cookie, { method: "POST", body: JSON.stringify({ state: "closed" }) }),
				)
			).status,
		).toBe(200);
		expect((await start(id)).status).toBe(404);
		expect((await start(id, share)).status).toBe(403);
	});

	it("checks the database clock when a prepared start or contact write has expired", async () => {
		const id = await create();
		const share = await issue(id);
		const row = await forms.db
			.prepare(`SELECT detached_capability.seal, form.entry_seal AS entrySeal,
				round(unixepoch('subsec') * 1000) - 1 AS expired FROM detached_capability
				INNER JOIN form ON form.id = detached_capability.form_id WHERE form.id = ?`)
			.bind(id)
			.first<{ seal: string; entrySeal: string; expired: number }>();
		expect(typeof row?.expired).toBe("number");
		const expired = row?.expired ?? 0;
		await forms.db
			.prepare("UPDATE form SET entry_expires_at = ? WHERE id = ?")
			.bind(expired, id)
			.run();
		const entry = {
			entryMode: "by-link" as const,
			entrySeal: row?.entrySeal ?? "",
			entryGeneration: Number(share.generation),
			entryExpiresAt: expired,
		};
		const begin = startStatements({
			id: "expired-start",
			formId: id,
			hash: share.hash,
			json: JSON.stringify(shortFeedback(id)),
			answersVersion: 1,
			seal: "response-seal",
			device: "phone",
			now: expired - 1,
			...entry,
		});
		const detached = keepApartLeaseStatement({
			id: 1234567,
			formId: id,
			answers: '{"contact":"reader@example.test"}',
			hash: share.hash,
			generation: entry.entryGeneration,
			seal: row?.seal ?? "",
			entrySeal: entry.entrySeal,
			entryExpiresAt: expired,
		});
		expect(await run([...begin, detached])).toEqual([0, 0, 0]);
	});

	it("losing-order owner issuance leaves no contact seal when another entry change wins", async () => {
		const id = await create();
		const row = await forms.db
			.prepare("SELECT owner_id AS ownerId, definition_hash AS hash FROM form WHERE id = ?")
			.bind(id)
			.first<{ ownerId: string; hash: string }>();
		const statements = entryStatements({
			formId: id,
			ownerId: row?.ownerId ?? "",
			previous: 0,
			generation: 1,
			mode: "by-link",
			seal: "new-entry-seal",
			expiresAt: Date.now() + 1000,
			definitionHash: row?.hash ?? "",
			detachedSeal: "new-contact-seal",
			now: Date.now(),
		});
		await forms.db.prepare("UPDATE form SET entry_generation = 1 WHERE id = ?").bind(id).run();
		expect(await run(statements)).toEqual([0, 0, 0]);
		expect(await count("detached_capability", "form_id", id)).toBe(0);
	});
});
