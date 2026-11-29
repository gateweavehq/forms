import { expect, it } from "vitest";
import { keepApartStatement } from "../statements";
import { migratedD1 } from "./faulty-d1";

it("keeps existing detached answers and reserves each live save mark within its form", async () => {
	const { d1, dispose, migrateRest } = await migratedD1("detached-save-index", { before: "0010_" });
	try {
		const insert = d1.prepare(
			"INSERT INTO detached_answer (id, form_id, answers, save_id) VALUES (?, ?, '{}', ?)",
		);
		await d1.batch([
			insert.bind(12, "first", "save"),
			insert.bind(21, "first", null),
			insert.bind(33, "first", null),
			insert.bind(41, "second", "save"),
		]);

		await migrateRest();

		const send = keepApartStatement({ id: 58, formId: "first", answers: "{}", save: "save" });
		const plan = await d1
			.prepare(`EXPLAIN QUERY PLAN ${send.sql}`)
			.bind(...send.params)
			.all<{ detail: string }>();
		expect(plan.results.map(({ detail }) => detail).join("\n")).toContain(
			"detached_answer_live_save_idx",
		);
		await expect(insert.bind(58, "first", "save").run()).rejects.toThrow(/UNIQUE/);
		await d1.batch([insert.bind(63, "first", null), insert.bind(72, "third", "save")]);
		const { results } = await d1
			.prepare("SELECT id, save_id FROM detached_answer ORDER BY id")
			.all();
		expect(results).toEqual([
			{ id: 12, save_id: "save" },
			{ id: 21, save_id: null },
			{ id: 33, save_id: null },
			{ id: 41, save_id: "save" },
			{ id: 63, save_id: null },
			{ id: 72, save_id: "save" },
		]);
	} finally {
		await dispose();
	}
});
