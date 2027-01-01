import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import { type FormEvent, useEffect, useState } from "react";
import * as v from "valibot";
import { LiveButton } from "#/components/live-button";
import { answered, authClient } from "#/lib/auth-client";
import { getDemoMode } from "#/lib/demo";
import { safeRedirect } from "#/lib/redirect";
import { refusal } from "#/lib/refusal";
import { optionalOrDropped } from "#/lib/results";
import { getSignUpClosed, getUser } from "#/lib/session";
import { forgetLoadedPages } from "#/lib/session-end";
import { strings } from "#/lib/strings";

const loginSearch = v.object({
	/** Where to go once signed in, such as the form's page that sent the person here. */
	redirect: optionalOrDropped(v.string()),
	mode: optionalOrDropped(v.picklist(["sign-in", "sign-up"])),
});

export const Route = createFileRoute("/login")({
	validateSearch: loginSearch,
	beforeLoad: async ({ search }) => {
		if (await getUser()) throw redirect({ href: safeRedirect(search.redirect) ?? "/forms" });
	},
	loader: async () => ({ signUpClosed: await getSignUpClosed(), demo: await getDemoMode() }),
	head: ({ match, loaderData }) => ({
		meta: [{ title: pageTitle(!loaderData?.demo && match.search.mode === "sign-up") }],
	}),
	component: LoginPage,
});

const field =
	"min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-base placeholder:text-muted-foreground";

const pageTitle = (signingUp: boolean) =>
	`${signingUp ? strings.auth.signUp : strings.auth.signIn} · ${strings.product}`;

function LoginPage() {
	const { signUpClosed, demo } = Route.useLoaderData();
	const search = Route.useSearch();
	const next = safeRedirect(search.redirect) ?? "/forms";
	const router = useRouter();
	const [mode, setMode] = useState<"sign-in" | "sign-up">(search.mode ?? "sign-in");
	const [error, setError] = useState<string>();
	const [pending, setPending] = useState(false);
	const signingIn = demo || mode === "sign-in";

	// Also after a session that ran out: nothing loaded before is kept for who signs in here.
	useEffect(() => forgetLoadedPages(router), [router]);
	// The tab says which of the two the page is on, which changes without leaving it.
	useEffect(() => {
		// Not there where the page's effects are run without a browser, as its unit test does.
		if (typeof document !== "undefined") document.title = pageTitle(!signingIn);
	}, [signingIn]);

	async function onSubmit(event: FormEvent<HTMLFormElement>) {
		event.preventDefault();
		const form = new FormData(event.currentTarget);
		const email = String(form.get("email"));
		const password = String(form.get("password"));
		setPending(true);
		setError(undefined);
		const result = await answered(
			signingIn
				? authClient.signIn.email({ email, password })
				: authClient.signUp.email({ email, password, name: String(form.get("name")) }),
		);
		setPending(false);
		if (result.error) {
			setError(refusal(result.error));
			return;
		}
		await router.invalidate();
		await router.navigate({ href: next });
	}

	return (
		<main className="mx-auto flex min-h-svh w-full max-w-sm flex-col justify-center gap-6 px-4 py-10">
			<div className="flex flex-col gap-1.5">
				<h1 className="text-2xl font-semibold tracking-tight">
					{signingIn ? strings.auth.signInTitle : strings.auth.signUpTitle}
				</h1>
				<p className="text-muted-foreground">{strings.auth.lead}</p>
			</div>
			{signUpClosed && (
				<p className="text-sm text-muted-foreground">
					{demo ? strings.auth.demoClosedNote : strings.auth.closedNote}
				</p>
			)}
			<form onSubmit={(event) => void onSubmit(event)} className="flex flex-col gap-4">
				{!signingIn && (
					<label className="flex flex-col gap-1.5 font-medium">
						{strings.auth.name}
						<input name="name" autoComplete="name" maxLength={100} required className={field} />
					</label>
				)}
				<label className="flex flex-col gap-1.5 font-medium">
					{strings.auth.email}
					<input name="email" type="email" autoComplete="email" required className={field} />
				</label>
				<div className="flex flex-col gap-1.5">
					<label className="flex flex-col gap-1.5 font-medium">
						{strings.auth.password}
						<input
							name="password"
							type="password"
							minLength={8}
							autoComplete={signingIn ? "current-password" : "new-password"}
							aria-describedby={signingIn ? undefined : "password-hint"}
							required
							className={field}
						/>
					</label>
					{!signingIn && (
						<p id="password-hint" className="text-sm text-muted-foreground">
							{strings.auth.passwordHint}
						</p>
					)}
				</div>
				{error && (
					<p role="alert" className="font-medium text-destructive">
						{error}
					</p>
				)}
				<LiveButton type="submit" disabled={pending}>
					{signingIn ? strings.auth.signIn : strings.auth.signUp}
				</LiveButton>
			</form>
			{!demo && (
				<p className="text-sm text-muted-foreground">
					{signingIn ? strings.auth.noAccount : strings.auth.haveAccount}{" "}
					<button
						type="button"
						className="min-h-11 font-medium text-foreground underline underline-offset-4"
						onClick={() => {
							setMode(signingIn ? "sign-up" : "sign-in");
							setError(undefined);
						}}
					>
						{signingIn ? strings.auth.signUp : strings.auth.signIn}
					</button>
				</p>
			)}
		</main>
	);
}
