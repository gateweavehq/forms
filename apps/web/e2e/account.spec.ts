import { strings } from "../src/lib/strings";
import { expect, test } from "./fixtures";
import { signUp } from "./owner";

// A request that never arrives, as on a train: every button that sent one has to say so.

test("says so when signing in gets no answer, and lets the person try again", async ({ page }) => {
	await page.route("**/api/auth/sign-in/**", (route) => route.abort());
	await page.goto("/login");
	const submit = page.getByRole("button", { name: strings.auth.signIn });
	await expect(submit).toBeEnabled();
	await page.getByLabel(strings.auth.email).fill("nobody@example.test");
	await page.getByLabel(strings.auth.password, { exact: true }).fill("correct-horse-battery");
	await submit.click();
	await expect(page.getByRole("alert")).toHaveText(strings.auth.failed);
	await expect(submit).toBeEnabled();
});

test("says so when a password change does not go through", async ({ page }) => {
	await signUp(page);
	await page.goto("/account");
	const change = page.getByRole("button", { name: strings.account.changePassword });
	await expect(change).toBeEnabled();

	await page.route("**/api/auth/change-password", (route) => route.abort());
	await page.getByLabel(strings.account.current, { exact: true }).fill("correct-horse-battery");
	await page.getByLabel(strings.account.next, { exact: true }).fill("another-horse-battery");
	await change.click();
	// Not "check the current password": nothing was checked.
	await expect(page.getByRole("alert")).toHaveText(strings.owner.failed);
	await expect(change).toBeEnabled();
});

test("says so when a sign-out does not go through", async ({ page }) => {
	await signUp(page);
	await page.goto("/account");
	const signOut = page.getByRole("button", { name: strings.auth.signOut });

	// No answer, and an answer that is an error.
	for (const answer of ["none", "error"]) {
		await page.reload();
		await expect(signOut).toBeEnabled();
		await page.route("**/api/auth/sign-out", (route) =>
			answer === "none" ? route.abort() : route.fulfill({ status: 500, body: "" }),
		);
		await signOut.click();
		await expect(page.getByRole("alert")).toHaveText(strings.owner.failed);
		await expect(page).toHaveURL(/\/account$/);
		await page.unroute("**/api/auth/sign-out");
	}
});
