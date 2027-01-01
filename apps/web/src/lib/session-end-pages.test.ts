import { type ComponentType, createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

// How the account page leaves when a session ends, and what the sign-in page does as it opens.

const calls: string[] = [];
const router = {
	clearCache: () => calls.push("clearCache"),
	invalidate: async () => calls.push("invalidate"),
	navigate: async () => calls.push("navigate"),
};
const pressed: Record<string, () => unknown> = {};
const effects: (() => unknown)[] = [];
const signOut = vi.fn();

vi.mock("react", async (original) => {
	const react = await original<typeof import("react")>();
	return { ...react, useEffect: (effect: () => unknown) => void effects.push(effect) };
});
vi.mock("@tanstack/react-router", () => ({
	createFileRoute: () => (options: object) => ({
		...options,
		useSearch: () => ({}),
		useLoaderData: () => ({ user: { name: "A", email: "a@example.com" }, forms: 0 }),
	}),
	Link: () => null,
	redirect: vi.fn(),
	useRouter: () => router,
}));
vi.mock("#/lib/auth-client", () => ({
	authClient: { signOut },
	answered: async (answer: unknown) => answer,
}));
vi.mock("#/lib/owner", () => ({ getMyForms: vi.fn() }));
vi.mock("#/lib/owner-client", () => ({ owner: async () => {} }));
vi.mock("#/lib/session", () => ({}));
vi.mock("#/lib/demo", () => ({ getDemoMode: vi.fn() }));
vi.mock("#/components/ui/button", () => ({
	Button: ({ children, onClick }: { children: ReactNode; onClick: () => unknown }) => {
		pressed.signOut = onClick;
		return children;
	},
}));
vi.mock("#/components/live-button", () => ({ LiveButton: () => null }));
vi.mock("#/components/owner/confirm", () => ({
	ConfirmButton: ({ onConfirm }: { onConfirm: (password: string) => unknown }) => {
		pressed.delete = () => onConfirm("a password");
		return null;
	},
}));

const assign = vi.fn();
beforeEach(() => {
	calls.length = 0;
	effects.length = 0;
	assign.mockClear();
	signOut.mockResolvedValue({ error: null });
	vi.stubGlobal("window", { location: { assign } });
});

const show = (route: unknown) =>
	renderToStaticMarkup(createElement((route as { component: ComponentType }).component));
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

it("leaves by a full load after signing out", async () => {
	show((await import("../routes/account")).Route);
	await pressed.signOut?.();
	await settled();
	expect(assign).toHaveBeenCalledWith("/login");
	expect(calls).toEqual([]);
});

it("stays when signing out did not work", async () => {
	signOut.mockResolvedValue({ error: { status: 500 } });
	show((await import("../routes/account")).Route);
	await pressed.signOut?.();
	await settled();
	expect(assign).not.toHaveBeenCalled();
	expect(calls).toEqual([]);
});

it("leaves by a full load after deleting the account", async () => {
	show((await import("../routes/account")).Route);
	await pressed.delete?.();
	expect(assign).toHaveBeenCalledWith("/login");
	expect(calls).toEqual([]);
});

it("drops the kept pages when the sign-in page opens", async () => {
	show((await import("../routes/login")).Route);
	for (const effect of effects) effect();
	expect(calls).toContain("clearCache");
});
