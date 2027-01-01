import { plantForm } from "../test/made-up";
import { expect, test } from "./fixtures";
import { forward, heading } from "./helpers";
import { bringIn, freshId, respond, signUp, tab } from "./owner";

// What a person needs who does not see the page, or works it with a keyboard or a thumb.

const said = "[data-announcer]";

test("moves to a heading and says what was done, after each thing it asked about", async ({
	page,
	browser,
}, info) => {
	const id = freshId(info);
	await signUp(page);
	await bringIn(page, id);
	await page.getByRole("button", { name: "Open it for answers" }).click();
	await expect(page.getByText("This form is open.")).toBeVisible();
	await respond(browser, id, "A lot", { finish: true });
	await respond(browser, id, "Some", { finish: false });

	const prefix = await page.evaluate(async (form) => {
		const made = await fetch(`/api/owner/forms/${form}/machine-keys`, { method: "POST" });
		return ((await made.json()) as { prefix: string }).prefix;
	}, id);
	await page.reload();
	await expect(page.getByText(`Key ${prefix}…`, { exact: true })).toBeVisible();
	await page.getByRole("button", { name: "End key" }).click();
	await page.getByRole("dialog").getByRole("button", { name: "End key" }).click();
	await expect(page.getByRole("heading", { level: 2, name: "Machine keys" })).toBeFocused();
	await expect(page.locator(said)).toHaveText("Key ended");

	await page.getByRole("button", { name: "Close it" }).click();
	await page.getByRole("dialog").getByRole("button", { name: "Close it" }).click();
	await expect(page.locator(said)).toHaveText("Closed");
	await expect(
		page
			.locator("section")
			.filter({ hasText: "This form is closed." })
			.getByRole("heading", { level: 2 }),
	).toBeFocused();

	// The count is read when a filter changes it: the same line stays and its words change.
	await tab(page, "Responses").click();
	const counted = page.getByTestId("counted");
	await expect(counted).toHaveAttribute("aria-live", "polite");
	await counted.evaluate((element) => element.setAttribute("data-same", "yes"));
	await page.getByLabel("Answer").selectOption({ label: "A lot" });
	await expect(counted).toHaveText("Counting 1 of the 2 responses to this version.");
	await expect(counted).toHaveAttribute("data-same", "yes");

	await page.locator("[data-response]").click();
	await page.getByRole("button", { name: "Delete this response" }).click();
	await page.getByRole("dialog").getByRole("button", { name: "Delete this response" }).click();
	await expect(page).toHaveURL(new RegExp(`/forms/${id}/responses(\\?|$)`));
	await expect(page.locator(said)).toHaveText("Deleted");
	await expect(page.getByRole("heading", { level: 1 })).toBeFocused();

	await tab(page, "Settings").click();
	await page.getByRole("button", { name: "Delete this form" }).click();
	const dialog = page.getByRole("dialog");
	await dialog.getByRole("textbox").fill(id);
	await dialog.getByRole("button", { name: "Delete the form" }).click();
	await expect(page).toHaveURL(/\/forms$/);
	await expect(page.getByRole("heading", { level: 1, name: "Your forms" })).toBeFocused();
	await expect(page.locator(said)).toHaveText("Deleted");
});

test("keeps the focus on Save, and has the line for 'Saved' there before its words", async ({
	page,
}, info) => {
	const id = freshId(info);
	await signUp(page);
	await bringIn(page, id);
	const name = page.getByLabel("Name of the person or organisation");
	await name.fill("Made-up Fern Society");
	const save = page.getByRole("button", { name: "Save" });
	const form = page.locator("form").filter({ has: save });
	await form.getByRole("status").evaluate((element) => element.setAttribute("data-same", "yes"));
	await save.focus();
	await page.keyboard.press("Enter");
	await expect(form.getByRole("status")).toHaveText(
		"Saved. New responses start under this version.",
	);
	await expect(form.getByRole("status")).toHaveAttribute("data-same", "yes");
	await expect(save).toBeFocused();
	await expect(name).toHaveValue("Made-up Fern Society");
});

test("names the sign-up tab, and writes large enough that a phone does not zoom", async ({
	page,
	isMobile,
}) => {
	await page.goto("/login?mode=sign-up");
	await expect(page).toHaveTitle("Create account · Gateweave Forms");
	await expect(page.getByRole("button", { name: "Create account" })).toBeEnabled();
	await page.getByRole("button", { name: "Sign in" }).click();
	await expect(page).toHaveTitle("Sign in · Gateweave Forms");

	await signUp(page);
	await page.goto("/forms/new");
	await expect(page.getByLabel("Or paste it")).toHaveCSS("font-size", isMobile ? "16px" : "14px");
});

test("ties an error to the rows it is about, and marks what is required", async ({
	page,
	browser,
}, info) => {
	const id = freshId(info);
	await signUp(page);
	const definition = plantForm(id);
	const questions = [
		{
			id: "care",
			type: "grid",
			label: "How often?",
			required: true,
			rows: [
				{ id: "water", label: "Water" },
				{ id: "feed", label: "Feed" },
			],
			columns: [
				{ id: "often", label: "Often" },
				{ id: "rarely", label: "Rarely" },
			],
		},
		{
			id: "names",
			type: "fields",
			label: "What are they called?",
			fields: [
				{ id: "first", label: "First plant", required: true },
				{ id: "second", label: "Second plant" },
			],
		},
		{ id: "word", type: "short_text", label: "One word for them?", required: true },
	];
	await bringIn(page, id, {
		...definition,
		sections: definition.sections.map((section, index) =>
			index === 0 ? { ...section, questions } : section,
		) as typeof definition.sections,
	});
	await page.getByRole("button", { name: "Open it for answers" }).click();
	await expect(page.getByText("This form is open.")).toBeVisible();

	const visitor = await (await browser.newContext()).newPage();
	await visitor.goto(`/f/${id}`);
	await visitor.getByRole("button", { name: "Start" }).click();
	await expect(heading(visitor, "Your home")).toBeVisible();
	await forward(visitor);

	const water = visitor.getByRole("radiogroup", { name: "Water" });
	const feed = visitor.getByRole("radiogroup", { name: "Feed" });
	await expect(water).toHaveAttribute("aria-required", "true");
	await water.getByText("Often").click();
	await forward(visitor);
	const gridError = await visitor.getByRole("alert").getAttribute("id");
	await expect(feed).toHaveAttribute("aria-invalid", "true");
	await expect(feed).toHaveAttribute("aria-describedby", gridError ?? "");
	await expect(water).not.toHaveAttribute("aria-invalid", "true");
	await feed.getByText("Rarely").click();
	await forward(visitor);

	const first = visitor.getByLabel("First plant");
	const second = visitor.getByLabel("Second plant");
	await expect(first).toHaveAttribute("aria-required", "true");
	await expect(second).not.toHaveAttribute("aria-required", "true");
	await forward(visitor);
	const fieldError = await visitor.getByRole("alert").getAttribute("id");
	await expect(first).toHaveAttribute("aria-invalid", "true");
	await expect(first).toHaveAttribute("aria-describedby", fieldError ?? "");
	await expect(second).not.toHaveAttribute("aria-invalid", "true");
	await first.fill("Fern");
	await forward(visitor);

	await expect(visitor.getByRole("textbox")).toHaveAttribute("aria-required", "true");
});
