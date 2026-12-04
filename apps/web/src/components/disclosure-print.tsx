import { getRouteApi, useHydrated } from "@tanstack/react-router";
import { LiveButton } from "./live-button";

const form = getRouteApi("/f/$form");

export function DisclosurePrint({ label }: { label: string }) {
	const { origins } = form.useLoaderData();
	const hydrated = useHydrated();
	// The respondent document's sandbox blocks print dialogs.
	if (origins && (!hydrated || window.location.origin === origins.respondent)) return null;
	return <LiveButton onClick={() => window.print()}>{label}</LiveButton>;
}
