import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { type Forms, startForms } from "./forms-worker";

const DAY_MS = 24 * 60 * 60 * 1000;

interface Health {
	ok: boolean;
	jobs: Array<{ name: string; ageMinutes: number | null; state: string }>;
}

async function health(forms: Forms) {
	const response = await forms.fetch("/health/jobs");
	return { response, body: (await response.json()) as Health };
}

/** Responses two days old, oldest first: `old-00001`, `old-00002` and so on, with one answer each. */
async function addOld(forms: Forms, count: number) {
	const old = Date.now() - 2 * DAY_MS;
	const numbers = `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${count})`;
	await forms.db
		.prepare(
			"INSERT OR IGNORE INTO definition (hash, form_id, json) VALUES ('hash', 'made-up', '{}')",
		)
		.run();
	await forms.db
		.prepare(
			`${numbers} INSERT INTO response
			(id, form_id, definition_hash, answers_version, secret_seal, device, created_at, updated_at)
			SELECT printf('old-%05d', i), 'made-up', 'hash', 1, 'seal', 'desk', ${old} + i, ${old} FROM n`,
		)
		.run();
}

async function oldLeft(forms: Forms): Promise<number> {
	const row = await forms.db
		.prepare("SELECT count(*) AS n FROM response WHERE id LIKE 'old-%'")
		.first<{ n: number }>();
	return row?.n ?? -1;
}

async function addEndedSession(forms: Forms) {
	await forms.db.batch([
		forms.db.prepare(
			"INSERT OR IGNORE INTO user (id, name, email) VALUES ('u', 'Made Up', 'made-up@example.test')",
		),
		forms.db.prepare(
			"INSERT INTO session (id, expires_at, token, updated_at, user_id) VALUES ('ended', 1, 't', 1, 'u')",
		),
	]);
}

async function sessions(forms: Forms): Promise<number> {
	const row = await forms.db.prepare("SELECT count(*) AS n FROM session").first<{ n: number }>();
	return row?.n ?? -1;
}

function refuseDeleting(forms: Forms, id: string) {
	return forms.db
		.prepare(
			`CREATE TRIGGER refused BEFORE DELETE ON response WHEN OLD.id = '${id}'
			BEGIN SELECT RAISE(ABORT, 'refused'); END`,
		)
		.run();
}

describe("GET /health/jobs", () => {
	let forms: Forms;
	beforeAll(async () => {
		forms = await startForms();
	});
	afterAll(() => forms.dispose());
	beforeEach(async () => {
		await forms.db.prepare("DELETE FROM cron_run").run();
	});

	it("is late before the first run, and ok after one", async () => {
		const before = await health(forms);
		expect(before.response.status).toBe(503);
		expect(before.body).toEqual({
			ok: false,
			jobs: [{ name: "ended-sessions", ageMinutes: null, state: "late" }],
		});

		await forms.scheduled();

		const after = await health(forms);
		expect(after.response.status).toBe(200);
		expect(after.response.headers.get("Cache-Control")).toBe("public, max-age=60");
		expect(after.response.headers.get("Set-Cookie")).toBeNull();
		expect(after.body).toEqual({
			ok: true,
			jobs: [{ name: "ended-sessions", ageMinutes: 0, state: "ok" }],
		});
	});

	// A daily job is late after two days and 15 minutes.
	it.each([
		[2 * 24 * 60 + 14, "ok", 200],
		[2 * 24 * 60 + 16, "late", 503],
	])("calls a daily run %i minutes old %s", async (minutes, state, status) => {
		await forms.db
			.prepare("INSERT INTO cron_run (job, ran_at, ok) VALUES ('ended-sessions', ?, 1)")
			.bind(Date.now() - minutes * 60_000)
			.run();
		const { response, body } = await health(forms);
		expect(response.status).toBe(status);
		expect(body.jobs).toEqual([{ name: "ended-sessions", ageMinutes: minutes, state }]);
	});

	it("answers 503 with an empty list when the runs cannot be read", async () => {
		await forms.db.prepare("ALTER TABLE cron_run RENAME TO gone").run();
		try {
			const { response, body } = await health(forms);
			expect(response.status).toBe(503);
			expect(body).toEqual({ ok: false, jobs: [] });
		} finally {
			await forms.db.prepare("ALTER TABLE gone RENAME TO cron_run").run();
		}
	});
});

describe("feedback copies past their seven days", () => {
	let forms: Forms;
	beforeAll(async () => {
		forms = await startForms();
	});
	afterAll(() => forms.dispose());

	async function addCopy(id: string, daysAgo: number, state = "pending") {
		await forms.db
			.prepare(
				`INSERT INTO feedback_outbox
				(id, response_id, connector_id, delivery_id, sent_at, payload_json, created_at, state)
				VALUES (?1, ?1, 'c', ?1, ?2, '{"note":"made up"}', ?2, ?3)`,
			)
			.bind(id, Date.now() - daysAgo * DAY_MS, state)
			.run();
	}

	it("are ended and cleared by the daily clean-up, unless they ran out long ago", async () => {
		await addCopy("due", 7.1);
		await addCopy("held", 8, "claimed");
		await addCopy("waiting", 6.9);
		await addCopy("taken", 8, "accepted");
		await addCopy("from-before", 9.1);

		await forms.scheduled();

		const { results } = await forms.db
			.prepare(
				"SELECT id, state, result_code AS code, payload_json = '' AS cleared FROM feedback_outbox ORDER BY id",
			)
			.all();
		expect(results).toEqual([
			{ id: "due", state: "ended", code: "window-expired", cleared: 1 },
			{ id: "from-before", state: "pending", code: null, cleared: 0 },
			{ id: "held", state: "ended", code: "window-expired", cleared: 1 },
			{ id: "taken", state: "accepted", code: null, cleared: 0 },
			{ id: "waiting", state: "pending", code: null, cleared: 0 },
		]);
	});
});

describe("ended sessions past what one run deletes", () => {
	let forms: Forms;
	beforeAll(async () => {
		forms = await startForms();
	});
	afterAll(() => forms.dispose());

	it("leaves the rest to the next run, and says that it did", async () => {
		await forms.db.batch([
			forms.db.prepare(
				"INSERT INTO user (id, name, email) VALUES ('u', 'Made Up', 'made-up@example.test')",
			),
			forms.db.prepare(
				`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 10001)
				INSERT INTO session (id, expires_at, token, updated_at, user_id)
				SELECT 'ended-' || i, 1, 't-' || i, 1, 'u' FROM n`,
			),
		]);

		await expect(forms.scheduled()).rejects.toThrow();
		expect(await sessions(forms)).toBe(1);
		expect((await health(forms)).body.jobs[0]?.state).toBe("failed");

		await forms.scheduled();
		expect(await sessions(forms)).toBe(0);
		expect((await health(forms)).body.jobs[0]?.state).toBe("ok");
	});
});

describe("a new or upgraded deployment", () => {
	let forms: Forms;
	beforeAll(async () => {
		forms = await startForms();
	});
	afterAll(() => forms.dispose());

	it("is ok before its first cron", async () => {
		const { response, body } = await health(forms);
		expect(response.status).toBe(200);
		expect(body.jobs).toEqual([{ name: "ended-sessions", ageMinutes: 0, state: "ok" }]);
	});
});

describe("the demo's cron", () => {
	let forms: Forms;
	beforeAll(async () => {
		forms = await startForms({ settings: { FORMS_DEMO: "1" } });
	});
	afterAll(() => forms.dispose());
	beforeEach(async () => {
		await forms.db.prepare("DROP TRIGGER IF EXISTS refused").run();
		await forms.db.batch(
			["response", "session", "cron_run"].map((table) => forms.db.prepare(`DELETE FROM ${table}`)),
		);
	});

	it("runs each step on its own, and still fails when one does", async () => {
		await addOld(forms, 1);
		await addEndedSession(forms);
		await refuseDeleting(forms, "old-00001");

		await expect(forms.scheduled()).rejects.toThrow();

		expect(await sessions(forms)).toBe(0);
		const { response, body } = await health(forms);
		expect(response.status).toBe(503);
		expect(body.jobs).toEqual([
			{ name: "demo-retention", ageMinutes: 0, state: "failed" },
			{ name: "ended-sessions", ageMinutes: 0, state: "ok" },
		]);
	});

	// An hourly job is late after two hours and 15 minutes.
	it("is measured by its own hour", async () => {
		await forms.db
			.prepare("INSERT INTO cron_run (job, ran_at, ok) VALUES ('demo-retention', ?, 1)")
			.bind(Date.now() - 136 * 60_000)
			.run();
		const { body } = await health(forms);
		expect(body.jobs[0]).toEqual({ name: "demo-retention", ageMinutes: 136, state: "late" });
	});

	it("deletes the oldest in parts, so one that cannot go holds back only its own part", async () => {
		await addOld(forms, 1200);
		await refuseDeleting(forms, "old-01200");

		await expect(forms.scheduled()).rejects.toThrow();

		expect(await oldLeft(forms)).toBe(200);
	});

	it("stops after a bounded number of parts, and says that it did", async () => {
		await addOld(forms, 10_001);

		await expect(forms.scheduled()).rejects.toThrow();
		expect(await oldLeft(forms)).toBe(1);
		expect((await health(forms)).body.jobs[0]?.state).toBe("failed");

		await forms.scheduled();
		expect(await oldLeft(forms)).toBe(0);
		expect((await health(forms)).body.jobs[0]?.state).toBe("ok");
	});

	it("deletes what is kept apart in parts too", async () => {
		await forms.db
			.prepare(
				`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1200)
				INSERT INTO detached_answer (id, form_id, answers) SELECT i, 'made-up', '{}' FROM n`,
			)
			.run();

		await forms.scheduled();

		expect(
			await forms.db.prepare("SELECT count(*) AS n FROM detached_answer").first<{ n: number }>(),
		).toEqual({ n: 0 });
	});
});
