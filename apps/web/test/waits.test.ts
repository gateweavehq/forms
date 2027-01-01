import { responsesCsv } from "@gateweave/forms-results";
import { parseDefinition } from "@gateweave/forms-schema";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDb, schema } from "../src/server/db";
import { faulty } from "../src/server/db/faulty-d1";
import { loadRecords, recordPages } from "../src/server/results";
import { as, signUp } from "./accounts";
import { type Forms, startForms } from "./forms-worker";
import { plantForm } from "./made-up";

vi.mock("cloudflare:workers", () => ({ env: {} }));

/** What a page or a file asks of the database, and that asking less answers the same. */

let forms: Forms;
let owner: string;
const FORM = "plants-waits";
const PLANTED = 103;
const json = { "Content-Type": "application/json" };

const ownerCall = (method: string, path: string, body?: unknown) =>
	forms.fetch(
		`/api/owner/${path}`,
		as(owner, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
	);

beforeAll(async () => {
	forms = await startForms();
	owner = await signUp(forms);
	expect((await ownerCall("POST", "forms", { definition: plantForm(FORM) })).status).toBe(201);
	expect((await ownerCall("POST", `forms/${FORM}/state`, { state: "open" })).status).toBe(200);
	const started = (await (
		await forms.fetch(`/api/forms/${FORM}/responses`, {
			method: "POST",
			headers: json,
			body: JSON.stringify({ device: "desk" }),
		})
	).json()) as { id: string };
	// Copies of that one, several to each moment, so that a page can end between equal times.
	await forms.db
		.prepare(
			`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${PLANTED - 1})
			INSERT INTO response (id, form_id, definition_hash, answers_version, secret_seal, device, created_at, updated_at)
			SELECT printf('copy-%05d', i), form_id, definition_hash, answers_version, secret_seal, device,
				created_at + i / 7, updated_at FROM response, n WHERE id = ?1`,
		)
		.bind(started.id)
		.run();
	await forms.db
		.prepare(
			`INSERT INTO answer (response_id, question_id, item_id, value, active_ms, changes, updated_at)
			SELECT id, 'count', '', '4', 1000, 0, 0 FROM response
			UNION ALL SELECT id, 'light', '', '{"option":"dim"}', 500, 0, 0 FROM response
				WHERE id NOT LIKE '%3'`,
		)
		.run();
});
afterAll(() => forms.dispose());

describe("the responses' file", () => {
	it("is the file of all responses at once, byte for byte, however the reads fall", async () => {
		const db = createDb(forms.db as unknown as D1Database);
		const row = await db.select().from(schema.form).where(eq(schema.form.id, FORM)).get();
		const parsed = parseDefinition(plantForm(FORM));
		if (!row || !parsed.ok) throw new Error("Missing fixture");
		// Responses without answers, and reads that end inside a response and between equal times.
		await forms.db.prepare("DELETE FROM answer WHERE response_id LIKE '%7'").run();
		const all = await loadRecords(db, row, row.definitionHash);
		const rows = all.reduce(
			(sum, one) => sum + Math.max(1, Object.keys(one.answers.questions).length),
			0,
		);
		for (const size of [1, 2, 3, 7, 50, 1000]) {
			const counted = faulty(forms.db as unknown as D1Database);
			const read = [];
			const pages = recordPages(createDb(counted.database), row, row.definitionHash, size);
			for await (const page of pages) read.push(...page);
			expect(read).toEqual(all);
			// No more reads than the rows need.
			expect(counted.state.sent).toHaveLength(Math.floor(rows / size) + 1);
		}

		const file = await forms.fetch(`/api/owner/forms/${FORM}/export/responses.csv`, as(owner));
		expect(file.status).toBe(200);
		const whole = `\uFEFF${responsesCsv(parsed.definition, all)}`;
		expect(Buffer.from(await file.arrayBuffer()).equals(Buffer.from(whole))).toBe(true);
		expect(whole.split("\r\n")).toHaveLength(PLANTED + 2);
	});
});

describe("a form's pages", () => {
	it("count what the form holds only where it is about to be deleted", async () => {
		// A count of what the form holds reads this table; no other part of these pages does.
		await forms.db.prepare("ALTER TABLE detached_answer RENAME TO detached_away").run();
		try {
			const overview = await forms.fetch(`/forms/${FORM}`, as(owner));
			expect(overview.status).toBe(200);
			expect(await overview.text()).toContain("Plants at home");
		} finally {
			await forms.db.prepare("ALTER TABLE detached_away RENAME TO detached_answer").run();
		}
		const settings = await (await forms.fetch(`/forms/${FORM}/settings`, as(owner))).text();
		expect(settings).toContain(`${PLANTED} responses`);
	});
});
