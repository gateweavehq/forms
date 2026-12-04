import { createFileRoute, notFound, Outlet } from "@tanstack/react-router";
import { useEffect } from "react";
import { Notice } from "#/components/notice";
import { getForm } from "#/lib/forms";
import { strings } from "#/lib/strings";

function FormPages() {
	const { definition, state, origins } = Route.useLoaderData();
	const respondentOrigin = origins?.respondent;
	useEffect(() => {
		if (window.location.origin !== respondentOrigin) return;
		const follow = (event: MouseEvent) => {
			const anchor = (event.target as Element | null)?.closest("a[href]");
			if (!(anchor instanceof HTMLAnchorElement)) return;
			const url = new URL(anchor.href);
			// Each respondent document loads its data on the server because this origin
			// does not expose server functions. Keep disclosure navigation in the same frame.
			if (url.origin === respondentOrigin && url.pathname.startsWith("/f/")) {
				event.preventDefault();
				window.location.assign(url.href);
			}
		};
		document.addEventListener("click", follow, true);
		return () => document.removeEventListener("click", follow, true);
	}, [respondentOrigin]);
	if (state === "restricted") return <Outlet />;
	// A draft has pages only for its owner, under /forms. Here it is not open yet.
	if (!definition) return <Notice title={strings.formDraft.title}>{strings.formDraft.body}</Notice>;
	return <Outlet />;
}

/** A form's pages: its first page and its responses' pages share the definition loaded here. */
export const Route = createFileRoute("/f/$form")({
	loader: async ({ params }) => {
		const form = await getForm({ data: params.form });
		if (!form) throw notFound();
		return form;
	},
	head: ({ loaderData }) => ({
		meta: [
			{
				title: loaderData?.definition
					? `${loaderData.definition.title} · ${strings.product}`
					: strings.product,
			},
		],
	}),
	component: FormPages,
	notFoundComponent: () => (
		<Notice title={strings.formNotFound.title}>{strings.formNotFound.body}</Notice>
	),
});
