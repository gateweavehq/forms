import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { signUp } from "./accounts";
import { type Forms, startForms } from "./forms-worker";

const DAY_MS = 24 * 60 * 60 * 1000;

let forms: Forms;
let owner: string;

beforeAll(async () => {
	forms = await startForms();
	await signUp(forms);
});
afterAll(() => forms.dispose());

async function sessionIds(): Promise<string[]> {
	const { results } = await forms.db.prepare("SELECT id FROM session").all<{ id: string }>();
	return results.map((row) => row.id).sort();
}

function addSession(id: string, endsAt: number) {
	return forms.db
		.prepare(
			"INSERT INTO session (id, expires_at, token, updated_at, user_id) VALUES (?, ?, ?, ?, ?)",
		)
		.bind(id, endsAt, `token-${id}`, endsAt, owner);
}

describe("sessions past their end", () => {
	let signedIn: string;

	it("are told apart by an end stored as milliseconds", async () => {
		const row = await forms.db
			.prepare("SELECT id, user_id, typeof(expires_at) AS type, expires_at AS ends FROM session")
			.first<{ id: string; user_id: string; type: string; ends: number }>();
		expect(row?.type).toBe("integer");
		expect(row?.ends).toBeGreaterThan(Date.now());
		expect(row?.ends).toBeLessThan(Date.now() * 2);
		signedIn = row?.id ?? "";
		owner = row?.user_id ?? "";
	});

	it("go on the scheduled run, and a live one stays", async () => {
		await forms.db.batch([
			addSession("ended", Date.now() - 60_000),
			addSession("long-ended", Date.now() - 400 * DAY_MS),
			addSession("live", Date.now() + DAY_MS),
		]);

		await forms.scheduled();

		expect(await sessionIds()).toEqual(["live", signedIn].sort());
	});

	it("go in batches, so a backlog is cleared in one run", async () => {
		const ended = Date.now() - DAY_MS;
		await forms.db.batch(Array.from({ length: 1201 }, (_, i) => addSession(`old-${i}`, ended)));

		await forms.scheduled();

		expect(await sessionIds()).toEqual(["live", signedIn].sort());
	});
});
