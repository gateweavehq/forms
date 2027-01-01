import { shortFeedback } from "../test/short-feedback";
import { expect, test } from "./fixtures";
import { CONSENT, FORM, forward, heading } from "./helpers";
import { signUp } from "./owner";

// Share and response fragments must not appear in a retained trace on failure.
test.use({ trace: "off" });

test("FRM-8 R1b keeps open entry usable without browser session storage", async ({ page }) => {
	await page.addInitScript(() => {
		Object.defineProperty(window, "sessionStorage", {
			get() {
				throw new DOMException("Disabled for this test", "SecurityError");
			},
		});
	});
	await page.goto(FORM);
	await page.getByLabel(CONSENT).check();
	await page.getByRole("button", { name: "Start" }).click();
	await expect(heading(page, "You and your kitchen")).toBeVisible();
});

async function ownedFeedback(
	page: import("@playwright/test").Page,
	id: string,
	definition = shortFeedback(id),
) {
	await signUp(page);
	const statuses = await page.evaluate(
		async ({ id, definition }) => {
			const created = await fetch("/api/owner/forms", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ definition }),
			});
			const opened = await fetch(`/api/owner/forms/${id}/state`, {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ state: "open" }),
			});
			return [created.status, opened.status];
		},
		{ id, definition },
	);
	expect(statuses).toEqual([201, 200]);
	await page.goto(`/forms/${id}/settings`);
	await page.getByRole("button", { name: "Issue or rotate private link" }).click();
	const link = await page
		.getByLabel("New private link. Copy it now; it will not be shown again.")
		.inputValue();
	return new URL(link).hash.slice(1);
}

async function linkedPage(
	browser: import("@playwright/test").Browser,
	id: string,
	fragment: string,
) {
	const context = await browser.newContext({ viewport: { width: 320, height: 844 } });
	await context.addInitScript(
		({ id, fragment }) => {
			if (
				!location.hash &&
				(location.pathname === `/f/${id}` || location.pathname === `/f/${id}/stored`)
			)
				history.replaceState(null, "", `#${fragment}`);
		},
		{ id, fragment },
	);
	const page = await context.newPage();
	await page.goto(`/f/${id}`);
	return { context, page };
}

test("asks before a private link is replaced, revoked or given up", async ({ page }, info) => {
	const id = `r1-ask-${info.project.name}-${Math.random().toString(36).slice(2, 8)}`;
	await ownedFeedback(page, id);
	const link = page.getByLabel("New private link. Copy it now; it will not be shown again.");
	const first = await link.inputValue();
	const presses = [
		["Issue or rotate private link", "Replace the private link?"],
		["Revoke private link", "Revoke the private link?"],
		["Use open entry", "Let anyone with the address start?"],
	] as const;
	for (const [button, title] of presses) {
		await page.getByRole("button", { name: button }).click();
		const dialog = page.getByRole("dialog", { name: title });
		await dialog.getByRole("button", { name: "Cancel" }).click();
		await expect(dialog).toBeHidden();
	}
	// Nothing changed: the same link still stands and entry is still by link.
	await expect(link).toHaveValue(first);
	await expect(page.getByText("The current private link admits new responses")).toBeVisible();
	await page.getByRole("button", { name: "Revoke private link" }).click();
	await page.getByRole("dialog").getByRole("button", { name: "Revoke private link" }).click();
	await expect(page.getByText("No current private link.")).toBeVisible();
	await page.getByRole("button", { name: "Use open entry" }).click();
	await page.getByRole("dialog").getByRole("button", { name: "Use open entry" }).click();
	await expect(page.getByText("Open entry: anyone with the form address")).toBeVisible();
});

test("FRM-8 R1c at 320 px: private entry, visible focus, large keyboard controls and optional completion", async ({
	page: owner,
	browser,
}, info) => {
	const id = `r1-short-${info.project.name}-${Math.random().toString(36).slice(2, 8)}`;
	const fragment = await ownedFeedback(owner, id);
	const direct = await browser.newPage();
	await direct.goto(`/f/${id}`);
	await expect(direct.getByRole("heading", { name: "Made-up quick feedback" })).toHaveCount(0);
	await direct.close();
	const { context, page } = await linkedPage(browser, id, fragment);
	await expect(heading(page, "Made-up quick feedback")).toBeVisible();
	const disclosure = await context.newPage();
	await disclosure.goto(`/f/${id}/stored`);
	await expect(disclosure.getByRole("heading", { name: "What is stored" })).toBeVisible();
	await expect(disclosure.getByText("Made-up Feedback Team")).toBeVisible();
	await disclosure.close();
	const begin = performance.now(); // Start click begins the interval.
	await page.getByRole("button", { name: "Start" }).click();
	await expect(heading(page, "Two quick questions")).toBeVisible();
	await forward(page);
	await expect(heading(page, "How was the visit?")).toBeFocused();
	const radio = page.getByRole("radio", { name: "Good" });
	await radio.focus();
	await page.keyboard.press("Space");
	await expect(radio).toBeChecked();
	const label = radio.locator("xpath=ancestor::label");
	const box = await label.boundingBox();
	expect((box?.height ?? 0) >= 44 && (box?.width ?? 0) >= 44).toBe(true);
	expect(await label.evaluate((element) => getComputedStyle(element).outlineWidth)).toBe("2px");
	await forward(page);
	await expect(heading(page, "What could be better?")).toBeFocused();
	await page.getByRole("textbox").fill("A shorter wait");
	await forward(page);
	await expect(heading(page, "Thank you")).toBeVisible();
	await page.getByRole("textbox", { name: "May we contact you?" }).fill("reader@example.test");
	const responseAddress = new URL(page.url());
	const responseId = responseAddress.pathname.split("/").at(-1) ?? "";
	const responseSecret = responseAddress.hash.slice(1);
	await context.addCookies([
		{ name: "synthetic-session", value: "must-not-travel", url: responseAddress.origin },
	]);
	const contactRequest = page.waitForRequest(
		(request) =>
			request.method() === "POST" &&
			new URL(request.url()).pathname === `/api/forms/${id}/detached`,
	);
	await page.getByRole("button", { name: "Send" }).click();
	await expect(page.getByRole("status").getByText("Sent. Thank you.")).toBeVisible();
	const seconds = (performance.now() - begin) / 1000;
	const request = await contactRequest;
	const headers = await request.allHeaders();
	expect(Boolean(headers.referer)).toBe(false);
	expect(Boolean(headers.cookie)).toBe(false);
	expect(Boolean(headers.authorization?.startsWith("Bearer "))).toBe(true);
	const wire = JSON.stringify([request.url(), headers, request.postData()]);
	expect(Boolean(responseId && !wire.includes(responseId))).toBe(true);
	expect(Boolean(responseSecret && !wire.includes(responseSecret))).toBe(true);
	expect(seconds).toBeLessThan(20);
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= 320)).toBe(true);
	console.log(
		`FRM-8 R1c 320px Start click to optional contact confirmation ${seconds.toFixed(2)}s`,
	);
	await context.close();
});

test("FRM-8 R1c resumes on a second device after rotation and keeps contact optional", async ({
	page: owner,
	browser,
}, info) => {
	const id = `r1-resume-${info.project.name}-${Math.random().toString(36).slice(2, 8)}`;
	const fragment = await ownedFeedback(owner, id);
	const first = await linkedPage(browser, id, fragment);
	await expect(first.page.getByRole("button", { name: "Start" })).toBeEnabled();
	await first.page.getByRole("button", { name: "Start" }).click();
	await expect(heading(first.page, "Two quick questions")).toBeVisible();
	await forward(first.page);
	await expect(heading(first.page, "How was the visit?")).toBeVisible();
	const radio = first.page.getByRole("radio", { name: "Okay" });
	await radio.focus();
	await first.page.keyboard.press("Space");
	await expect(radio).toBeChecked();
	await forward(first.page);
	await expect(heading(first.page, "What could be better?")).toBeVisible();
	const address = new URL(first.page.url());
	const responseId = address.pathname.split("/").at(-1) ?? "";
	const secret = address.hash.slice(1);
	await owner.getByRole("button", { name: "Issue or rotate private link" }).click();
	await owner.getByRole("button", { name: "Issue a new link" }).click();
	await expect(owner.getByRole("button", { name: "Issue a new link" })).toBeHidden();
	const second = await browser.newContext();
	await second.addInitScript((secret) => {
		history.replaceState(null, "", `#${secret}`);
	}, secret);
	const resumed = await second.newPage();
	await resumed.goto(`/f/${id}/r/${responseId}`);
	await expect(heading(resumed, "What could be better?")).toBeVisible();
	await resumed.getByRole("textbox").fill("More shade");
	await forward(resumed);
	await expect(heading(resumed, "Thank you")).toBeVisible();
	await expect(resumed.getByText("May we contact you?")).toBeVisible();
	await first.context.close();
	await second.close();
});

test("FRM-8 R1b keeps a response's private disclosures after a revised form becomes public", async ({
	page: owner,
	browser,
}, info) => {
	const id = `r1-disclosure-${info.project.name}-${Math.random().toString(36).slice(2, 8)}`;
	const original = {
		...shortFeedback(id),
		consent: {
			title: "Original private consent",
			text: ["Original private wording for this feedback."],
			statement: "I agree to the original wording.",
		},
	};
	const fragment = await ownedFeedback(owner, id, original);
	const { context, page } = await linkedPage(browser, id, fragment);
	const unknownVersion = "0".repeat(64);
	for (const route of ["consent", "stored"]) {
		const missing = await page.request.get(`/f/${id}/${route}?v=${unknownVersion}`);
		expect(missing.status()).toBe(404);
	}
	await page.getByLabel(original.consent.statement).check();
	await page.getByRole("button", { name: "Start" }).click();
	await expect(heading(page, "Two quick questions")).toBeVisible();

	const revised = {
		...original,
		title: "Revised public feedback",
		controller: { name: "Public Feedback Team", contact: "public@example.test" },
		consent: { ...original.consent, title: "Public consent", text: ["Revised public wording."] },
	};
	const statuses = await owner.evaluate(
		async ({ id, revised }) => {
			const headers = { "Content-Type": "application/json" };
			const saved = await fetch(`/api/owner/forms/${id}/definition`, {
				method: "POST",
				headers,
				body: JSON.stringify({ definition: revised }),
			});
			const opened = await fetch(`/api/owner/forms/${id}/entry`, {
				method: "POST",
				headers,
				body: JSON.stringify({ action: "open" }),
			});
			return [saved.status, opened.status];
		},
		{ id, revised },
	);
	expect(statuses).toEqual([200, 200]);

	await page.getByRole("button", { name: "Options" }).click();
	await page.getByRole("button", { name: "Your answers and this device" }).click();
	const consentTab = context.waitForEvent("page");
	await page.getByRole("link", { name: "Open the consent text, to print or keep" }).click();
	const consent = await consentTab;
	await expect(heading(consent, original.consent.title)).toBeVisible();
	await expect(consent.getByText(original.consent.text[0] ?? "", { exact: true })).toBeVisible();
	const storedTab = context.waitForEvent("page");
	await consent.getByRole("link", { name: "What is stored about you" }).click();
	const stored = await storedTab;
	await expect(heading(stored, "What is stored")).toBeVisible();
	await expect(stored.getByText(original.controller.name, { exact: true })).toBeVisible();
	await expect(
		stored.getByText(`About the form "${original.title}"`, { exact: true }),
	).toBeVisible();

	const publicPage = await browser.newPage();
	await publicPage.goto(`/f/${id}`);
	await expect(heading(publicPage, revised.title)).toBeVisible();
	for (const tab of [consent, stored]) {
		const address = new URL(tab.url());
		const path = address.pathname + address.search;
		const source = await publicPage.request.get(path);
		const html = await source.text();
		expect(html.includes(original.consent.text[0] ?? "")).toBe(false);
		expect(html.includes(original.controller.name)).toBe(false);
		await publicPage.goto(path);
		await expect(heading(publicPage, "There is no such form")).toBeVisible();
		const missing = await publicPage.request.get(`${address.pathname}?v=${unknownVersion}`);
		expect(missing.status()).toBe(404);
		await tab.evaluate(() => {
			window.location.hash = "unavailable";
		});
		await expect(heading(tab, "There is no such form")).toBeVisible();
	}
	await publicPage.close();
	await context.close();
});
