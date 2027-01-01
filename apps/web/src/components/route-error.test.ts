import type { ReactElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { RouteError } from "./route-error";

const invalidate = vi.fn();
vi.mock("@tanstack/react-router", () => ({ useRouter: () => ({ invalidate }) }));

afterEach(() => vi.unstubAllGlobals());

/** Presses the button the screen for this error offers. */
function retry(error: Error) {
	const screen = RouteError({ error, reset: () => {} }) as ReactElement<{
		action: ReactElement<{ onClick: () => void }>;
	}>;
	screen.props.action.props.onClick();
}

// What Chrome, Firefox and Safari say when a page's own code files are gone after a release.
it.each([
	"Failed to fetch dynamically imported module: https://forms.test/assets/a.js",
	"error loading dynamically imported module: https://forms.test/assets/a.js",
	"Importing a module script failed.",
])("loads the page new on retry after %s", (message) => {
	const reload = vi.fn();
	vi.stubGlobal("window", { location: { reload } });
	retry(new TypeError(message));
	expect(reload).toHaveBeenCalledOnce();
	expect(invalidate).not.toHaveBeenCalled();
});

it("asks again without loading the page for any other failure", () => {
	const reload = vi.fn();
	vi.stubGlobal("window", { location: { reload } });
	retry(new Error("the server did not answer"));
	expect(invalidate).toHaveBeenCalledOnce();
	expect(reload).not.toHaveBeenCalled();
});
