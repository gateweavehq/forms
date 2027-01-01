import { createRootRoute, HeadContent, Scripts } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { Notice } from "#/components/notice";
import { getDemoMode } from "#/lib/demo";
import { strings } from "#/lib/strings";
import appCss from "../styles.css?url";

declare const __FORMS_BUILD__: string;
const buildMarker = typeof __FORMS_BUILD__ === "string" ? __FORMS_BUILD__ : "";

export const Route = createRootRoute({
	loader: async () => ({ demo: await getDemoMode() }),
	head: () => ({
		meta: [
			{ charSet: "utf-8" },
			{ name: "viewport", content: "width=device-width, initial-scale=1" },
			{ title: strings.product },
			{ name: "description", content: strings.tagline },
			// A form's link is for the people it was sent to, and a response's address is private.
			{ name: "robots", content: "noindex" },
			// The deploy's marker, so its smoke waits for the deploy it triggered rather than pass
			// on the one before it (scripts/turnstile-smoke.mjs).
			{ name: "gateweave-build", content: buildMarker },
		],
		links: [
			{ rel: "stylesheet", href: appCss },
			{ rel: "icon", href: "/favicon.svg", type: "image/svg+xml" },
			{ rel: "apple-touch-icon", href: "/apple-touch-icon.png" },
		],
	}),
	shellComponent: RootDocument,
	notFoundComponent: NotFound,
});

function RootDocument({ children }: { children: ReactNode }) {
	const { demo } = Route.useLoaderData();
	return (
		<html lang="en">
			<head>
				<HeadContent />
			</head>
			<body>
				{demo && (
					<div className="border-b bg-accent px-4 py-2 text-center text-sm font-medium">
						{strings.demo.banner}
					</div>
				)}
				{children}
				<div data-announcer aria-live="polite" className="sr-only" />
				<Scripts />
			</body>
		</html>
	);
}

function NotFound() {
	return <Notice title={strings.notFound.title}>{strings.notFound.body}</Notice>;
}
