import { createFileRoute, getRouteApi, useLocation } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Notice } from "#/components/notice";
import { StartPage } from "#/components/start-page";
import { loadEntry } from "#/lib/client";
import { strings } from "#/lib/strings";

const form = getRouteApi("/f/$form");

export const Route = createFileRoute("/f/$form/")({ component: Start });

function Start() {
	const { definition, state, turnstileSiteKey, version, origins } = form.useLoaderData();
	const { form: formId } = Route.useParams();
	const fragment = useLocation({ select: (location) => location.hash });
	const [loaded, setLoaded] = useState<{
		formId: string;
		fragment: string;
		entry: Awaited<ReturnType<typeof loadEntry>>;
	}>();
	useEffect(() => {
		if (state !== "restricted") return;
		let active = true;
		void loadEntry(formId).then(
			(entry) => {
				if (active) setLoaded({ formId, fragment, entry });
			},
			() => {
				if (active) setLoaded({ formId, fragment, entry: undefined });
			},
		);
		return () => {
			active = false;
		};
	}, [formId, fragment, state]);
	if (state === "restricted") {
		if (loaded?.formId !== formId || loaded.fragment !== fragment)
			return <p role="status">{strings.response.loading}</p>;
		const { entry } = loaded;
		if (!entry)
			return <Notice title={strings.formNotFound.title}>{strings.formNotFound.body}</Notice>;
		return (
			<StartPage
				definition={entry.definition}
				closed={entry.state === "closed"}
				turnstileSiteKey={entry.turnstileSiteKey}
				review={entry.review}
			/>
		);
	}
	// The layout shows a draft's notice and never renders this page for one.
	if (!definition) return null;
	return (
		<StartPage
			definition={definition}
			embedVersion={version}
			respondentOrigin={origins?.respondent}
			closed={state === "closed"}
			turnstileSiteKey={turnstileSiteKey}
		/>
	);
}
