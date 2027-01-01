import { createFileRoute, Link, notFound, useLocation } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import * as v from "valibot";
import { Contact } from "#/components/about-form";
import { DisclosurePrint } from "#/components/disclosure-print";
import { Notice } from "#/components/notice";
import { loadDisclosures } from "#/lib/client";
import { getStored } from "#/lib/forms";
import { optionalOrDropped } from "#/lib/results";
import { strings } from "#/lib/strings";

const t = strings.stored;

/**
 * What the server stores when someone answers this form, in plain words, on a page of its own
 * to read before answering and to print or keep. The list of what is stored comes from the
 * server's schema, not from this page: it shows a line for every column it is given. `v` names
 * the wording a response began under, when the form has changed since.
 */
export const Route = createFileRoute("/f/$form/stored")({
	validateSearch: v.object({ v: optionalOrDropped(v.pipe(v.string(), v.maxCodePoints(64))) }),
	loaderDeps: ({ search }) => search,
	loader: async ({ params, deps }) => {
		const found = await getStored({ data: { form: params.form, ...deps } });
		if (!found) throw notFound();
		return found;
	},
	component: StoredPage,
});

const heading = "text-lg font-semibold";

function Columns({ table, columns }: { table: string; columns: string[] }) {
	return (
		<ul className="flex list-disc flex-col gap-1.5 pl-5">
			{columns.map((column) => {
				const line = t.columns[table]?.[column];
				return (
					// A column nobody has described yet is still shown, by its name: the page must not
					// leave out something the server stores.
					<li
						key={column}
						data-stored={`${table}.${column}`}
						data-undescribed={line ? undefined : ""}
						className="break-words"
					>
						{line ?? column}
					</li>
				);
			})}
		</ul>
	);
}

function StoredPage() {
	const found = Route.useLoaderData();
	const { form } = Route.useParams();
	const { v } = Route.useSearch();
	const hash = useLocation({ select: (location) => location.hash });
	if (found !== "restricted") return <StoredContent found={found} />;
	return <PrivateStoredPage form={form} version={v} key={`${form}/${v ?? ""}#${hash}`} />;
}

function PrivateStoredPage({ form, version }: { form: string; version?: string }) {
	const [privateFound, setPrivateFound] = useState<Awaited<ReturnType<typeof loadDisclosures>>>();
	useEffect(() => {
		void loadDisclosures(form, version).then(setPrivateFound, () => setPrivateFound(undefined));
	}, [form, version]);
	if (!privateFound)
		return <Notice title={strings.formNotFound.title}>{strings.formNotFound.body}</Notice>;
	return <StoredContent found={privateFound} />;
}

function StoredContent({
	found,
}: {
	found: NonNullable<Awaited<ReturnType<typeof loadDisclosures>>>;
}) {
	const { title, controller, withdrawal, keepsApart, feedback, columns, historyDays, embed } =
		found;
	const hash = useLocation({ select: (location) => location.hash });
	const [fragment, setFragment] = useState<string>();
	useEffect(() => setFragment(hash), [hash]);
	const { form } = Route.useParams();
	const privateLink = /^r\.([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{43})$/.exec(fragment ?? "");
	return (
		<main className="mx-auto flex w-full max-w-xl flex-col gap-6 px-4 py-8 sm:px-6">
			<header className="flex flex-col gap-1">
				<h1 className="text-2xl font-semibold tracking-tight">{t.heading}</h1>
				<p className="text-sm text-muted-foreground break-words">{t.of(title)}</p>
			</header>
			<p>{t.lead}</p>
			<p>{t.entry}</p>
			{embed && (
				<section className="flex flex-col gap-2">
					<h2 className={heading}>{t.embedTitle}</h2>
					<p>{t.embed}</p>
					<ul className="list-disc pl-5">
						{Object.entries(embed.context).map(
							([key, values]) =>
								values &&
								values.length > 0 && (
									<li key={key}>
										{strings.embed.fields[key as keyof typeof strings.embed.fields]}:{" "}
										{values.join(", ")}
									</li>
								),
						)}
					</ul>
				</section>
			)}

			<section className="flex flex-col gap-2">
				<h2 className={heading}>{t.controllerTitle}</h2>
				{controller ? (
					<>
						<p className="break-words">
							<span dir="auto" className="font-medium text-start">
								{controller.name}
							</span>
							{" · "}
							<Contact contact={controller.contact} />
						</p>
						<p className="text-sm text-muted-foreground">{t.controllerBody}</p>
					</>
				) : (
					<p>{t.noController}</p>
				)}
			</section>

			<section className="flex flex-col gap-2">
				<h2 className={heading}>{t.notTitle}</h2>
				<ul className="flex list-disc flex-col gap-1.5 pl-5">
					{t.not.map((line) => (
						<li key={line}>{line}</li>
					))}
				</ul>
			</section>

			<section className="flex flex-col gap-2">
				<h2 className={heading}>{t.tables.response}</h2>
				<Columns table="response" columns={columns.response} />
			</section>

			<section className="flex flex-col gap-2">
				<h2 className={heading}>{t.tables.answer}</h2>
				<Columns table="answer" columns={columns.answer} />
			</section>

			<section className="flex flex-col gap-2">
				<h2 className={heading}>{t.tables.responseSave}</h2>
				<Columns table="responseSave" columns={columns.responseSave} />
			</section>

			{keepsApart && (
				<section className="flex flex-col gap-2">
					<h2 className={heading}>{t.tables.detachedAnswer}</h2>
					<p>{t.detachedLead}</p>
					<Columns table="detachedAnswer" columns={columns.detachedAnswer} />
					<p>{t.detachedLimit}</p>
				</section>
			)}

			{feedback && (
				<>
					<section className="flex flex-col gap-2">
						<h2 className={heading}>{t.tables.feedbackPreview}</h2>
						<Columns table="feedbackPreview" columns={columns.feedbackPreview} />
					</section>

					<section className="flex flex-col gap-2">
						<h2 className={heading}>{t.tables.feedbackOutbox}</h2>
						<Columns table="feedbackOutbox" columns={columns.feedbackOutbox} />
					</section>
				</>
			)}

			<section className="flex flex-col gap-2">
				<h2 className={heading}>{t.withdrawTitle}</h2>
				<p>{strings.about.withdrawal[withdrawal]}</p>
				<p>{t.withdrawDoes}</p>
				<p>{t.withdrawCount}</p>
				{keepsApart && <p>{t.withdrawDetached}</p>}
				<p>{t.withdrawCopies}</p>
			</section>

			<section className="flex flex-col gap-2">
				<h2 className={heading}>{t.historyTitle}</h2>
				<p>{t.history(historyDays)}</p>
			</section>

			<section className="flex flex-col gap-2">
				<h2 className={heading}>{t.logTitle}</h2>
				<p>{t.log}</p>
			</section>

			{/* What is on paper needs no buttons. */}
			<div className="flex flex-wrap items-center gap-4 print:hidden">
				<DisclosurePrint label={t.print} />
				{privateLink ? (
					<a
						href={`/f/${encodeURIComponent(form)}/r/${privateLink[1]}#${privateLink[2]}`}
						className="inline-flex min-h-11 items-center font-medium underline underline-offset-4"
					>
						{t.back}
					</a>
				) : (
					<Link
						to="/f/$form"
						params={{ form }}
						hash={fragment}
						className="inline-flex min-h-11 items-center font-medium underline underline-offset-4"
					>
						{t.back}
					</Link>
				)}
			</div>
		</main>
	);
}
