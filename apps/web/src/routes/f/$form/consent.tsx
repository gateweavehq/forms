import { createFileRoute, Link, notFound, useLocation } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import * as v from "valibot";
import { AboutForm } from "#/components/about-form";
import { DisclosurePrint } from "#/components/disclosure-print";
import { Notice } from "#/components/notice";
import { RichTextView } from "#/components/rich-text";
import { loadDisclosures } from "#/lib/client";
import { getConsent } from "#/lib/forms";
import { optionalOrDropped } from "#/lib/results";
import { strings } from "#/lib/strings";

const t = strings.consentCopy;

/**
 * A form's consent text on a page of its own, to print or save: what a person agreed to is
 * theirs to keep. `v` names the wording a response began under, when the form has changed since.
 */
export const Route = createFileRoute("/f/$form/consent")({
	validateSearch: v.object({ v: optionalOrDropped(v.pipe(v.string(), v.maxCodePoints(64))) }),
	loaderDeps: ({ search }) => search,
	loader: async ({ params, deps }) => {
		const found = await getConsent({ data: { form: params.form, ...deps } });
		if (!found) throw notFound();
		return found;
	},
	component: ConsentCopy,
});

function ConsentCopy() {
	const found = Route.useLoaderData();
	const { form } = Route.useParams();
	const { v } = Route.useSearch();
	const hash = useLocation({ select: (location) => location.hash });
	if (found !== "restricted") return <ConsentContent found={found} />;
	return <PrivateConsentCopy form={form} version={v} key={`${form}/${v ?? ""}#${hash}`} />;
}

function PrivateConsentCopy({ form, version }: { form: string; version?: string }) {
	const [privateFound, setPrivateFound] = useState<Awaited<ReturnType<typeof loadDisclosures>>>();
	useEffect(() => {
		void loadDisclosures(form, version).then(setPrivateFound, () => setPrivateFound(undefined));
	}, [form, version]);
	if (!privateFound)
		return <Notice title={strings.formNotFound.title}>{strings.formNotFound.body}</Notice>;
	return <ConsentContent found={privateFound} />;
}

function ConsentContent({
	found,
}: {
	found: Pick<
		NonNullable<Awaited<ReturnType<typeof loadDisclosures>>>,
		"title" | "consent" | "controller" | "withdrawal"
	>;
}) {
	const { title, consent, controller, withdrawal } = found;
	const hash = useLocation({ select: (location) => location.hash });
	const [fragment, setFragment] = useState<string>();
	useEffect(() => setFragment(hash), [hash]);
	const { form } = Route.useParams();
	const { v } = Route.useSearch();
	const privateLink = /^r\.([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{43})$/.exec(fragment ?? "");
	const back = privateLink ? (
		<a
			href={`/f/${encodeURIComponent(form)}/r/${privateLink[1]}#${privateLink[2]}`}
			className="font-medium underline underline-offset-4"
		>
			{t.back}
		</a>
	) : (
		<Link
			to="/f/$form"
			params={{ form }}
			hash={fragment}
			className="font-medium underline underline-offset-4"
		>
			{t.back}
		</Link>
	);
	if (!consent) {
		return (
			<Notice title={t.noneTitle} action={back}>
				{t.noneBody}
			</Notice>
		);
	}
	return (
		<main className="mx-auto flex w-full max-w-xl flex-col gap-6 px-4 py-8 sm:px-6">
			<header className="flex flex-col gap-1">
				<p className="text-sm text-muted-foreground">{t.heading}</p>
				<h1 dir="auto" className="text-2xl font-semibold tracking-tight break-words text-start">
					{consent.title ?? title}
				</h1>
				<p className="text-sm text-muted-foreground break-words">{t.of(title)}</p>
			</header>
			<RichTextView text={consent.text} />
			<section className="flex flex-col gap-1 rounded-xl border p-4">
				<p className="text-sm text-muted-foreground">{t.statement}</p>
				<p dir="auto" className="font-medium break-words text-start">
					{consent.statement}
				</p>
			</section>
			{/* What the first page said beside the consent belongs to what was agreed to. */}
			<AboutForm
				fragment={fragment}
				formId={form}
				controller={controller ?? undefined}
				withdrawal={withdrawal}
				{...(v ? { version: v } : {})}
			/>
			{/* What is on paper needs no buttons. */}
			<div className="flex flex-wrap items-center gap-4 print:hidden">
				<DisclosurePrint label={t.print} />
				{back}
			</div>
		</main>
	);
}
