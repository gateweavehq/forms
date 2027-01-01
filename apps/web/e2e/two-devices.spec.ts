import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { forward, heading, skipTo, start, stored } from "./helpers";

/** One response open on two devices: what was answered on the second is not written over. */

const YEARS = "For how many years have you baked bread at home?";

/** The person switches back to this device. */
async function comeBack(page: Page): Promise<void> {
	await page.evaluate(() => window.dispatchEvent(new Event("focus")));
}

const years = async (page: Page) => (await stored(page)).answers.questions.years?.value;

test("a card left open shows the answer given elsewhere, and does not write over it", async ({
	page,
	context,
}) => {
	await start(page);
	await skipTo(page, YEARS);
	await expect.poll(async () => (await stored(page)).position).toContain("years");

	const other = await context.newPage();
	await other.goto(page.url());
	await expect(heading(other, YEARS)).toBeVisible();
	await other.getByPlaceholder("Years").fill("5");
	await forward(other);
	await expect.poll(() => years(other)).toBe(5);

	await comeBack(page);
	await expect(page.getByPlaceholder("Years")).toHaveValue("5");
	await forward(page);
	await expect(heading(page, YEARS)).toBeHidden();
	await expect.poll(() => years(page)).toBe(5);
});

test("an unsent answer does not replace one given elsewhere since, and the person is told", async ({
	page,
	context,
}) => {
	await start(page);
	await skipTo(page, YEARS);
	await expect.poll(async () => (await stored(page)).position).toContain("years");
	const address = page.url();

	// No connection from here on: the answer stays in this browser.
	await page.route("**/api/responses/*/progress", (route) => route.abort());
	await page.getByPlaceholder("Years").fill("2");
	await forward(page);
	await expect(page.getByRole("alert")).toContainText("has not been saved yet");
	await page.close();

	const other = await context.newPage();
	await other.addInitScript(() => {
		// The other device has a storage of its own.
		Object.defineProperty(window, "localStorage", {
			value: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
		});
	});
	await other.goto(address);
	await expect(heading(other, YEARS)).toBeVisible();
	await other.getByPlaceholder("Years").fill("5");
	await forward(other);
	await expect.poll(() => years(other)).toBe(5);

	const again = await context.newPage();
	await again.goto(address);
	await expect(again.getByRole("alert")).toContainText("The newer answer was kept.");
	await expect.poll(() => years(again)).toBe(5);
});
