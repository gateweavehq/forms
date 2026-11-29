import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import { CONSENT, FORM, heading, open, skipTo, start } from "./helpers";

/** Opens what a person can do about their own answers, from the options in the header. */
async function openYourAnswers(page: Page): Promise<void> {
	await page.getByRole("button", { name: "Options" }).click();
	await page.getByRole("button", { name: "Your answers and this device" }).click();
	await expect(page.getByRole("dialog")).toBeVisible();
}

test("withdraws a response that is not finished, and its answers are gone", async ({ page }) => {
	await start(page);
	const url = new URL(page.url());
	const id = url.pathname.split("/").pop() ?? "";
	const headers = { Authorization: `Bearer ${url.hash.slice(1)}` };
	expect((await page.request.get(`/api/responses/${id}`, { headers })).status()).toBe(200);

	await openYourAnswers(page);
	const dialog = page.getByRole("dialog");
	await dialog.getByRole("button", { name: "Delete my answers" }).click();
	// It asks once more before it does it.
	await expect(dialog.getByText("This cannot be undone.")).toBeVisible();
	await dialog.getByRole("button", { name: "Yes, delete them" }).click();

	await expect(page.getByRole("heading", { name: "Your answers were deleted" })).toBeVisible();
	expect((await page.request.get(`/api/responses/${id}`, { headers })).status()).toBe(404);

	// And the form's link no longer offers them.
	await open(page);
	await expect(page.getByText("You started this form on this device")).toHaveCount(0);
});

test("shows a lost withdrawal reply as deleted when the response is already gone", async ({
	page,
}) => {
	await start(page);
	await page.route("**/api/responses/*", async (route) => {
		if (route.request().method() !== "DELETE") {
			await route.continue();
			return;
		}
		const response = await route.fetch();
		await route.fulfill({ response, status: 500 });
	});

	await openYourAnswers(page);
	const dialog = page.getByRole("dialog");
	await dialog.getByRole("button", { name: "Delete my answers" }).click();
	await dialog.getByRole("button", { name: "Yes, delete them" }).click();

	await expect(page.getByRole("heading", { name: "Your answers were deleted" })).toBeVisible();
	await expect(page.getByText("Your answers could not be deleted", { exact: false })).toHaveCount(
		0,
	);
});

test("shows a withdrawal error when the response cannot be checked again", async ({ page }) => {
	await start(page);
	await openYourAnswers(page);
	const dialog = page.getByRole("dialog");
	await dialog.getByRole("button", { name: "Delete my answers" }).click();

	let checkedAgain = false;
	await page.route("**/api/responses/*", async (route) => {
		if (route.request().method() === "DELETE") {
			const response = await route.fetch();
			expect(response.ok()).toBe(true);
			await route.abort();
		} else if (route.request().method() === "GET") {
			checkedAgain = true;
			await route.fulfill({ status: 503 });
		} else {
			await route.continue();
		}
	});

	await dialog.getByRole("button", { name: "Yes, delete them" }).click();
	await expect(
		dialog.getByText("Your answers could not be deleted", { exact: false }),
	).toBeVisible();
	await expect(page.getByRole("heading", { name: "Your answers were deleted" })).toHaveCount(0);
	expect(checkedAgain).toBe(true);
});

test("forgets a response on this device, and leaves it where it is stored", async ({ page }) => {
	await start(page);
	const url = new URL(page.url());
	const id = url.pathname.split("/").pop() ?? "";
	const headers = { Authorization: `Bearer ${url.hash.slice(1)}` };

	await open(page);
	await expect(page.getByText("You started this form on this device")).toBeVisible();
	await page.getByRole("button", { name: "Forget it on this device" }).click();
	await expect(page.getByText("You started this form on this device")).toHaveCount(0);
	await page.reload();
	await expect(page.getByRole("button", { name: "Start" })).toBeEnabled();
	await expect(page.getByText("You started this form on this device")).toHaveCount(0);

	// The answers are still there for whoever has the address.
	expect((await page.request.get(`/api/responses/${id}`, { headers })).status()).toBe(200);
});

test("forgets from inside the form too, and goes back to its first page", async ({ page }) => {
	await start(page);
	await openYourAnswers(page);
	await page.getByRole("dialog").getByRole("button", { name: "Forget on this device" }).click();
	await expect(page).toHaveURL(new RegExp(`${FORM}$`));
	await expect(page.getByRole("button", { name: "Start" })).toBeEnabled();
	await expect(page.getByText("You started this form on this device")).toHaveCount(0);
});

test("gives the consent text on a page of its own, to print or keep", async ({ page }) => {
	await open(page);
	const link = page.getByRole("link", { name: "Open this text on its own, to print or keep" });
	await expect(link).toHaveAttribute("href", `${FORM}/consent`);
	await page.goto(`${FORM}/consent`);
	await expect(heading(page, "Before you start")).toBeVisible();
	await expect(page.getByText(CONSENT)).toBeVisible();
	await expect(page.getByRole("button", { name: "Print or save as PDF" })).toBeEnabled();
	// On paper there are no buttons.
	await page.emulateMedia({ media: "print" });
	await expect(page.getByRole("button", { name: "Print or save as PDF" })).toBeHidden();
	await expect(page.getByText(CONSENT)).toBeVisible();
});

test("says when a closed form leaves the separate send unconfirmed", async ({ page }) => {
	await start(page);
	await skipTo(page, "Thank you");
	let firstStatus: number | undefined;
	await page.route("**/api/forms/*/detached", async (route) => {
		if (firstStatus === undefined) {
			const stored = await route.fetch();
			firstStatus = stored.status();
			await route.fulfill({ response: stored, status: 500 });
			return;
		}
		await route.fulfill({
			status: 404,
			contentType: "application/json",
			body: JSON.stringify({ error: "There is no such form." }),
		});
	});
	await page.getByRole("textbox").fill("reader@example.test");
	await page.getByRole("button", { name: "Send" }).click();
	await expect(page.getByRole("alert")).toBeVisible();
	expect(firstStatus).toBe(201);
	await page.getByRole("button", { name: "Send" }).click();
	await expect(page.getByRole("status")).toHaveText(
		"The form closed before we could confirm this separate send.",
	);
	// Nothing to try again, and nothing that reads as a fault.
	await expect(page.getByRole("alert")).toHaveCount(0);
	await expect(page.getByRole("button", { name: "Send" })).toHaveCount(0);
	await expect(heading(page, "Thank you")).toBeVisible();
});
