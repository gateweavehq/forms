import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Forms, startForms } from "./forms-worker";

let forms: Forms;

beforeAll(async () => {
	forms = await startForms();
});
afterAll(() => forms.dispose());

interface Started {
	id: string;
	secret: string;
}

type Answers = Record<string, { value: unknown; activeMs: number; changes: number }>;

function post(path: string, body: unknown, started?: Started) {
	return forms.fetch(path, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			...(started ? { Authorization: `Bearer ${started.secret}` } : {}),
		},
		body: JSON.stringify(body),
	});
}

async function start(): Promise<Started> {
	const response = await post("/api/forms/home-baking/responses", {
		device: "phone",
		consent: true,
	});
	return (await response.json()) as Started;
}

async function save(started: Started, question: string, value: unknown, item?: string) {
	const response = await post(
		`/api/responses/${started.id}/progress`,
		{ answer: { question, value, activeMs: 500, ...(item ? { item } : {}) } },
		started,
	);
	expect(response.status).toBe(200);
}

async function read(started: Started) {
	const response = await forms.fetch(`/api/responses/${started.id}`, {
		headers: { Authorization: `Bearer ${started.secret}` },
	});
	return (await response.json()) as {
		answers: { questions: Answers; items: Record<string, Answers> };
		completed: boolean;
	};
}

const complete = (started: Started) => post(`/api/responses/${started.id}/complete`, {}, started);

describe("a response whose answers were changed on the way", () => {
	it("loses the answers to questions the person is no longer asked, as soon as the change is saved", async () => {
		const started = await start();
		// Rye: stopped, with its follow-ups answered. Then the status is changed back.
		await save(started, "made", { option: "stopped" }, "rye-bread");
		await save(started, "stopped-why", { options: ["time", "other"] }, "rye-bread");
		await save(started, "stopped-why-other", "No oven for a year", "rye-bread");
		await save(started, "again", { option: "recipe" }, "rye-bread");
		await save(started, "recipe-fix", "The crumb", "rye-bread");
		await save(started, "made", { option: "never" }, "rye-bread");
		// Pita: stopped and still stopped, but the reason that opened a question was unticked.
		await save(started, "made", { option: "stopped" }, "pita");
		await save(started, "stopped-why", { options: ["other"] }, "pita");
		await save(started, "stopped-why-other", "Too flat", "pita");
		await save(started, "stopped-why", { options: ["time"] }, "pita");
		// And outside the breads: a starter's age, then no starter after all.
		await save(started, "starter", { option: "yes" });
		await save(started, "starter-age", 2);
		await save(started, "starter", { option: "no" });

		// Without finishing: what hung on the old answers went when the new ones were saved.
		// Someone who leaves now has not left "No oven for a year" behind under a bread they
		// say they never made.
		const open = await read(started);
		expect(open.completed).toBe(false);
		expect(Object.keys(open.answers.items["rye-bread"] ?? {})).toEqual(["made"]);
		expect(Object.keys(open.answers.items.pita ?? {}).sort()).toEqual(["made", "stopped-why"]);
		expect(open.answers.questions["starter-age"]).toBeUndefined();
		const before = await forms.db
			.prepare("SELECT question_id, item_id FROM answer WHERE response_id = ?")
			.bind(started.id)
			.all();
		expect(before.results).toHaveLength(4);
		expect(JSON.stringify(before.results)).not.toContain("recipe-fix");

		expect((await complete(started)).status).toBe(200);
		const done = await read(started);
		expect(done.completed).toBe(true);
		expect(done.answers.items["rye-bread"]).toEqual({
			made: { value: { option: "never" }, activeMs: 1_000, changes: 1 },
		});
		expect(Object.keys(done.answers.items.pita ?? {}).sort()).toEqual(["made", "stopped-why"]);
		expect(Object.keys(done.answers.questions).sort()).toEqual(["starter"]);
		// Gone from the table, not hidden by the reader.
		const { results } = await forms.db
			.prepare("SELECT question_id, item_id FROM answer WHERE response_id = ?")
			.bind(started.id)
			.all();
		expect(results).toHaveLength(4);
		expect(JSON.stringify(results)).not.toContain("recipe-fix");
	});

	it("removes a legacy unreached row before storing the reached time at completion", async () => {
		const started = await start();
		await save(started, "made", { option: "never" }, "naan");
		await save(started, "often", null);
		// As a row from before this rule, or from two requests at once, would be.
		await forms.db
			.prepare(
				"INSERT INTO answer (response_id, question_id, item_id, value, active_ms, changes, updated_at) VALUES (?, 'recipe-fix', 'naan', '\"The heat\"', 900, 0, 1)",
			)
			.bind(started.id)
			.run();
		expect((await complete(started)).status).toBe(200);
		const { results } = await forms.db
			.prepare("SELECT question_id FROM answer WHERE response_id = ? ORDER BY question_id")
			.bind(started.id)
			.all();
		expect(results).toEqual([{ question_id: "made" }, { question_id: "often" }]);
		// Two reached cards at 500 ms each, including the skipped one, and no owner read.
		expect(
			await forms.db
				.prepare("SELECT reached_active_ms FROM response WHERE id = ?")
				.bind(started.id)
				.first("reached_active_ms"),
		).toBe(1000);
	});

	it("leaves alone what a saved answer does not close", async () => {
		const started = await start();
		await save(started, "made", { option: "stopped" }, "brioche");
		await save(started, "again", { option: "recipe" }, "brioche");
		await save(started, "recipe-fix", "Less butter", "brioche");
		// Another bread's status, and a question no rule looks at.
		await save(started, "made", { option: "never" }, "pita");
		await save(started, "years", 3);
		// The same status again, and another answer that still opens the same question.
		await save(started, "made", { option: "stopped" }, "brioche");
		expect(Object.keys((await read(started)).answers.items.brioche ?? {}).sort()).toEqual([
			"again",
			"made",
			"recipe-fix",
		]);
	});

	it("keeps every answer the final flow contains, a passed one included", async () => {
		const started = await start();
		await save(started, "made", { option: "stopped" }, "bagels");
		await save(started, "stopped-why", null, "bagels");
		await save(started, "again", { option: "no" }, "bagels");
		await save(started, "often", null);
		expect((await complete(started)).status).toBe(200);
		const done = await read(started);
		expect(done.answers.items.bagels).toMatchObject({
			made: { value: { option: "stopped" } },
			"stopped-why": { value: null },
			again: { value: { option: "no" } },
		});
		expect(done.answers.questions.often).toMatchObject({ value: null, activeMs: 500 });
	});

	it("is refused while a required grid, ranking or field is only partly answered", async () => {
		const started = await start();
		// This response's own definition, with three of its questions made required.
		const row = await forms.db
			.prepare(
				"SELECT d.json FROM response r JOIN definition d ON d.hash = r.definition_hash WHERE r.id = ?",
			)
			.bind(started.id)
			.first<{ json: string }>();
		const strict = JSON.parse(row?.json ?? "{}");
		for (const question of strict.sections[0].questions) {
			if (question.id === "tools" || question.id === "priorities") question.required = true;
			if (question.id === "flours") question.fields[1].required = true;
		}
		await forms.db.batch([
			forms.db
				.prepare("INSERT INTO definition (hash, form_id, json) VALUES (?, ?, ?)")
				.bind("strict", "home-baking", JSON.stringify(strict)),
			forms.db
				.prepare("UPDATE response SET definition_hash = ? WHERE id = ?")
				.bind("strict", started.id),
		]);

		// One row of three, one field that is not the required one, two options of four.
		await save(started, "tools", { rows: { scale: "always" } });
		await save(started, "flours", { fields: { wheat: "Strong white" } });
		await save(started, "priorities", { order: ["crust", "crumb"] });
		const logStart = forms.logs.length;
		const partly = await complete(started);
		expect(partly.status).toBe(422);
		const messages = forms.logs
			.slice(logStart)
			.map((log) => log.message)
			.join("\n");
		expect(messages).toContain("responses: complete 422 incomplete form=home-baking");
		for (const value of [started.id, started.secret, "Strong white"])
			expect(messages).not.toContain(value);
		expect(await partly.json()).toMatchObject({
			missing: ["q:tools", "q:flours", "q:priorities"],
		});

		await save(started, "tools", { rows: { scale: "always", thermometer: "never", pot: "never" } });
		await save(started, "flours", { fields: { rye: "Wholemeal" } });
		await save(started, "priorities", { order: ["crust", "crumb", "flavour", "keeping"] });
		expect((await complete(started)).status).toBe(200);
	});

	it("happens once: a second request to complete does not move the time", async () => {
		const started = await start();
		const [first, second] = await Promise.all([complete(started), complete(started)]);
		expect([first.status, second.status]).toEqual([200, 200]);
		const summary = () =>
			forms.db
				.prepare("SELECT completed_at, reached_active_ms FROM response WHERE id = ?")
				.bind(started.id)
				.first();
		const completed = await summary();
		expect(completed).toEqual({ completed_at: expect.any(Number), reached_active_ms: 0 });
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect((await complete(started)).status).toBe(200);
		expect(await summary()).toEqual(completed);
	});

	it("closes the response to an answer that was already on its way", async () => {
		const started = await start();
		// Sent together: whichever the database runs first, the response ends up complete and
		// holds either the answer from before completion or none, never one written after it.
		const [saved, done] = await Promise.all([
			post(
				`/api/responses/${started.id}/progress`,
				{ answer: { question: "often", value: { option: "weekly" }, activeMs: 1 } },
				started,
			),
			complete(started),
		]);
		expect(done.status).toBe(200);
		const stored = (await read(started)).answers.questions.often;
		if (saved.status === 200) expect(stored?.value).toEqual({ option: "weekly" });
		else {
			expect(saved.status).toBe(409);
			expect(stored).toBeUndefined();
		}
		const late = await post(
			`/api/responses/${started.id}/progress`,
			{ position: "q:years" },
			started,
		);
		expect(late.status).toBe(409);
	});
});

describe("finishing a response that is finished", () => {
	it("says that it already was, so that the page does not ask again for what is kept apart", async () => {
		const started = await start();
		// Whatever the form requires is left out of this: the response is closed by hand.
		await forms.db
			.prepare("UPDATE response SET completed_at = 1 WHERE id = ?")
			.bind(started.id)
			.run();
		expect(await (await complete(started)).json()).toMatchObject({ already: true });
	});
});
