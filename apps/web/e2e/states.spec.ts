import type { Page } from "@playwright/test";
import { shortFeedback } from "../test/short-feedback";
import { expect, test } from "./fixtures";
import { CONSENT, choose, forward, heading, skipTo, start } from "./helpers";
import { signUp } from "./owner";

// What a page says once something changed under it: the answers were deleted, the response was
// finished elsewhere, the form closed, a private link ended.

// Private links and response secrets must not stay in a trace.
test.use({ trace: "off" });

const slug = (name: string, project: string) =>
	`${name}-${project}-${Math.random().toString(36).slice(2, 8)}`;

/** Asks the owner API from the owner's signed-in page. */
function ownerCall(page: Page, path: string, body: unknown): Promise<number> {
	return page.evaluate(
		async ({ path, body }) =>
			(
				await fetch(`/api/owner/${path}`, {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(body),
				})
			).status,
		{ path, body },
	);
}

/** An account with the made-up short form, open. */
async function openForm(page: Page, id: string, definition: unknown = shortFeedback(id)) {
	await signUp(page);
	expect(await ownerCall(page, "forms", { definition })).toBe(201);
	expect(await ownerCall(page, `forms/${id}/state`, { state: "open" })).toBe(200);
}

async function begin(page: Page, id: string) {
	await page.goto(`/f/${id}`);
	await page.getByRole("button", { name: "Start" }).click();
	await expect(heading(page, "Two quick questions")).toBeVisible();
}

/** From the required question on, to the end page. */
async function answerToTheEnd(page: Page) {
	await choose(page, "Okay");
	await forward(page);
	await skipTo(page, "Thank you");
}

/** Deletes the response a page is on, as its person would from another device. */
async function deleteElsewhere(page: Page) {
	const url = new URL(page.url());
	const response = await page.request.delete(`/api/responses/${url.pathname.split("/").pop()}`, {
		headers: { Authorization: `Bearer ${url.hash.slice(1)}` },
	});
	expect(response.ok()).toBe(true);
}

test("says the answers are gone when they are deleted while someone fills in", async ({ page }) => {
	await start(page);
	await deleteElsewhere(page);
	await forward(page);
	await expect(heading(page, "These answers cannot be found")).toBeVisible();
});

test("shows what the server holds once a response was finished elsewhere", async ({
	page,
	context,
}, info) => {
	const id = slug("two", info.project.name);
	await openForm(page, id);
	await begin(page, id);
	await forward(page);
	await expect(heading(page, "How was the visit?")).toBeVisible();
	const other = await context.newPage();
	await other.goto(page.url());
	await expect(heading(other, "How was the visit?")).toBeVisible();
	await answerToTheEnd(other);

	await choose(page, "Good");
	await forward(page);
	await expect(heading(page, "Thank you")).toBeVisible();
	await page.getByText("What you answered").click();
	await expect(page.getByText("Good", { exact: true })).toHaveCount(0);
});

test("shows when a private link ends, and says when a save ended it", async ({ page }, info) => {
	const id = slug("link", info.project.name);
	await openForm(page, id);
	await page.goto(`/forms/${id}/settings`);
	await page.getByRole("button", { name: "Issue or rotate private link" }).click();
	await expect(page.getByText("admits new responses until", { exact: false })).toBeVisible();
	await page.getByLabel("Name").fill("Another made-up team");
	await page.getByRole("button", { name: "Save" }).click();
	await expect(page.getByText("The private link stopped working.", { exact: false })).toBeVisible();
});

test("shows the form is closed to someone who presses Start after it was", async ({
	page,
	browser,
}, info) => {
	const id = slug("closed", info.project.name);
	await openForm(page, id);
	const visitor = await (await browser.newContext()).newPage();
	await visitor.goto(`/f/${id}`);
	await expect(visitor.getByRole("button", { name: "Start" })).toBeEnabled();
	expect(await ownerCall(page, `forms/${id}/state`, { state: "closed" })).toBe(200);
	await visitor.getByRole("button", { name: "Start" }).click();
	await expect(visitor.getByText("This form is closed", { exact: false })).toBeVisible();
});

test("says a new definition was saved, and takes another", async ({ page }, info) => {
	const id = slug("replace", info.project.name);
	await openForm(page, id);
	await page.goto(`/forms/${id}/settings`);
	// Text typed before the page's script runs is lost, and this button waits for the script.
	await expect(page.getByRole("button", { name: "Issue or rotate private link" })).toBeEnabled();
	const next = { ...shortFeedback(id), title: "A newer made-up feedback" };
	await page.getByLabel("Or paste it").fill(JSON.stringify(next));
	await page.getByRole("button", { name: "Check it" }).click();
	await page.getByRole("button", { name: "Use this definition from now on" }).click();
	await expect(page.getByText("Saved. The new definition is in use.")).toBeVisible();
	await page.getByLabel("Or paste it").fill(JSON.stringify(shortFeedback(id)));
	await expect(page.getByRole("button", { name: "Check it" })).toBeEnabled();
});

test("opens the consent text of a form entered by private link", async ({
	page,
	browser,
}, info) => {
	const id = slug("consent", info.project.name);
	const definition = {
		...shortFeedback(id),
		consent: {
			title: "Made-up private consent",
			text: ["Made-up private wording."],
			statement: CONSENT,
		},
	};
	await openForm(page, id, definition);
	await page.goto(`/forms/${id}/settings`);
	await page.getByRole("button", { name: "Issue or rotate private link" }).click();
	const link = await page
		.getByLabel("New private link. Copy it now; it will not be shown again.")
		.inputValue();
	const context = await browser.newContext();
	const visitor = await context.newPage();
	await visitor.goto(link);
	const [copy] = await Promise.all([
		context.waitForEvent("page"),
		visitor.getByRole("link", { name: "Open this text on its own, to print or keep" }).click(),
	]);
	await expect(copy.getByText("Made-up private wording.")).toBeVisible();
});

test("says plainly that a separate send which was refused was not kept", async ({ page }, info) => {
	const id = slug("apart", info.project.name);
	await openForm(page, id);
	await begin(page, id);
	await forward(page);
	await answerToTheEnd(page);
	await page.getByRole("textbox", { name: "May we contact you?" }).fill("reader@example.test");
	await page.route(`**/api/forms/${id}/detached`, (route) =>
		route.fulfill({ status: 404, json: { error: "There is no such form." } }),
	);
	await page.getByRole("button", { name: "Send" }).click();
	await expect(page.getByRole("alert")).toContainText("This was not kept");
	await expect(page.getByRole("textbox", { name: "May we contact you?" })).toHaveValue(
		"reader@example.test",
	);
});

test("does not offer deleted answers as kept", async ({ page }) => {
	await start(page);
	await deleteElsewhere(page);
	await page.goto("/f/home-baking");
	await expect(page.getByRole("button", { name: "Start" })).toBeEnabled();
	await expect(page.getByText("You started this form on this device")).toHaveCount(0);
});
