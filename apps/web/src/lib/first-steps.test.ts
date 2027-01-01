import { createElement, type FunctionComponent } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BringIn } from "#/components/owner/bring-in";
import { Route } from "#/routes/login";
import { refusal } from "./refusal";
import { strings } from "./strings";

const search = vi.hoisted(() => ({ mode: "sign-up" }));
vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => (options: object) => ({
		options,
		useLoaderData: () => ({ signUpClosed: false, demo: false }),
		useSearch: () => search,
	}),
	redirect: vi.fn(),
	useRouter: () => ({}),
	useHydrated: () => true,
}));
vi.mock("#/lib/auth-client", () => ({ answered: vi.fn(), authClient: {} }));
vi.mock("#/lib/demo", () => ({ getDemoMode: vi.fn() }));
vi.mock("#/lib/session", () => ({ getSignUpClosed: vi.fn(), getUser: vi.fn() }));

const login = () => renderToString(createElement(Route.options.component as FunctionComponent));

describe("the first steps", () => {
	it("tells the password's length before the press, where an account is made", () => {
		expect(login()).toContain("At least 8 characters");
		search.mode = "sign-in";
		expect(login()).not.toContain("At least 8 characters");
	});

	it("names the setting when the page's address is not the server's", () => {
		expect(refusal({ code: "INVALID_ORIGIN", status: 403 })).toContain("BETTER_AUTH_URL");
		expect(refusal({ status: 500 })).toBe(strings.auth.failed);
	});

	it("links a sample where a definition is asked for", () => {
		const page = renderToString(
			createElement(BringIn, { acceptLabel: "Store", onAccept: async () => {} }),
		);
		expect(page).toMatch(/href="[^"]*examples\/quick-feedback\.json"[^>]*target="_blank"/);
	});
});
