import AxeBuilder from "@axe-core/playwright";
import type { Page } from "@playwright/test";
import { plantForm } from "../test/made-up";
import { expect, test } from "./fixtures";
import { choose, forward, heading, open, skipTo, start, stored } from "./helpers";
import { bringIn, freshId, respond, signUp, tab } from "./owner";

const tags = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];

test.setTimeout(180_000);

async function accessible(page: Page, state: string): Promise<void> {
	// Playwright considers the incoming card visible during its fade. Scan its settled colors.
	await page.evaluate(async () => {
		const animations = document
			.getAnimations()
			.filter((animation) =>
				Number.isFinite(animation.effect?.getComputedTiming().endTime ?? Infinity),
			);
		await Promise.allSettled(animations.map((animation) => animation.finished));
	});
	const result = await new AxeBuilder({ page }).withTags(tags).analyze();
	expect(result.violations, `${state}: ${JSON.stringify(result.violations, null, 2)}`).toEqual([]);
}

test("respondent entry, every question type, and completion meet WCAG A and AA", async ({
	page,
}) => {
	await open(page);
	await expect(heading(page, "Bread at home")).toBeVisible();
	await accessible(page, "respondent entry");
	await start(page);

	for (const [type, name] of [
		["single_choice", "How often do you bake bread?"],
		["number", "For how many years have you baked bread at home?"],
		["multiple_choice", "What do you bake for, mostly? Choose up to two."],
		["dropdown", "What do you bake in most often?"],
		["grid", "How often do you use each of these?"],
		["fields", "Which flours are in your kitchen right now?"],
		["ranking", "What matters most to you in a loaf? Put these in order, most important first."],
	] as const) {
		await skipTo(page, name);
		await expect(heading(page, name)).toBeVisible();
		await accessible(page, type);
	}

	await skipTo(page, "Sandwich loaf");
	await choose(page, "Used to make it, but stopped");
	await skipTo(page, "Why did you stop making sandwich loaves? Choose all that fit.");
	await choose(page, "Another reason");
	await forward(page);
	await expect(heading(page, "What was the other reason?")).toBeVisible();
	await accessible(page, "short_text");

	await skipTo(page, "Is there anything about baking at home that this survey should have asked?");
	await accessible(page, "long_text");
	await skipTo(page, "Thank you");
	await expect(
		page.getByRole("textbox", { name: "Would you like the results? Leave an email address." }),
	).toBeVisible();
	await accessible(page, "end page and email");
});

test("owner overview, questions, items, responses, and settings meet WCAG A and AA", async ({
	page,
	browser,
}, info) => {
	const id = freshId(info);
	const definition = plantForm(id);
	const questions = definition.sections[0]?.questions;
	if (!questions) throw new Error("Expected the fixture's first question section");
	const rankPrompt = "What matters most when caring for plants?";
	questions.push({
		id: "care-priority",
		type: "ranking",
		label: rankPrompt,
		options: [
			{ id: "water", label: "Watering" },
			{ id: "sun", label: "Sunlight" },
		],
	});
	await signUp(page);
	await bringIn(page, id, definition);
	await page.getByRole("button", { name: "Open it for answers" }).click();
	await expect(page.getByText("This form is open.")).toBeVisible();
	await respond(browser, id, "A lot", {
		finish: true,
		beforeFinish: async (respondent) => {
			await skipTo(respondent, rankPrompt);
			await respondent.getByRole("button", { name: "Watering, not ranked", exact: true }).click();
			await forward(respondent);
			await expect
				.poll(async () => (await stored(respondent)).answers.questions["care-priority"]?.value)
				.toEqual({ order: ["water"] });
		},
	});

	await tab(page, "Overview").click();
	await expect(page.getByTestId("completed")).toHaveText("1");
	await accessible(page, "owner overview");

	await tab(page, "Questions").click();
	await expect(page.locator('[data-question="light"]')).toBeVisible();
	const ranking = page.locator('[data-question="care-priority"]').getByRole("table");
	await expect(ranking.locator('thead th[scope="col"]')).toHaveCount(4);
	await expect(ranking.locator('tbody th[scope="row"]')).toHaveCount(2);
	await accessible(page, "owner questions");

	await tab(page, "Items").click();
	await expect(page.getByText("Monstera", { exact: true }).filter({ visible: true })).toBeVisible();
	await accessible(page, "owner items");

	await tab(page, "Responses").click();
	await expect(page.locator("[data-response]")).toHaveCount(1);
	await accessible(page, "owner responses");

	await tab(page, "Settings").click();
	await expect(page.getByText("This form is open.")).toBeVisible();
	await accessible(page, "owner settings");
});
