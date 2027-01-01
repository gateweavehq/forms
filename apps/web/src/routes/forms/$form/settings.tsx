import { createFileRoute, getRouteApi, notFound, useRouter } from "@tanstack/react-router";
import { type FormEvent, useEffect, useRef, useState } from "react";
import * as v from "valibot";
import { storedAddress } from "#/components/about-form";
import { LiveButton } from "#/components/live-button";
import { BringIn, refusalText } from "#/components/owner/bring-in";
import { ConfirmButton } from "#/components/owner/confirm";
import { moment } from "#/lib/format";
import { getFormHoldings, getFormKeys } from "#/lib/owner";
import { owner } from "#/lib/owner-client";
import { strings } from "#/lib/strings";

export const Route = createFileRoute("/forms/$form/settings")({
	// A form that is not the person's is the parent route's "not found"; there is nothing to list.
	loader: async ({ params }) => {
		const [keys, holds] = await Promise.all([
			getFormKeys({ data: params.form }),
			getFormHoldings({ data: params.form }),
		]);
		if (!holds) throw notFound();
		return { keys: keys ?? [], holds };
	},
	component: SettingsPage,
});

const form = getRouteApi("/forms/$form");
const t = strings.owner.settings;

const field =
	"min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 text-base font-normal";

/**
 * Who runs the form, to fill in or change. There is no builder, so this is the one line of a
 * definition that can be written here: a form brought in from elsewhere has none, and cannot
 * be opened without it.
 */
function ControllerForm({
	formId,
	definitionHash,
	controller,
	saved,
	onSaved,
}: {
	formId: string;
	definitionHash: string;
	controller: { name: string; contact: string } | null;
	/** Held by the page: saving changes what is stored, which makes these fields anew. */
	saved: boolean;
	onSaved: (saved: boolean) => void;
}) {
	const router = useRouter();
	const [saving, setSaving] = useState(false);
	const [failure, setFailure] = useState<string>();
	const fields = useRef<HTMLFormElement>(null);

	// The fields show what is stored, such as a new definition's own line. They are reset rather
	// than made anew, which would drop the focus and keep "Saved" from being read.
	// biome-ignore lint/correctness/useExhaustiveDependencies: a change of what is stored is the cue
	useEffect(() => fields.current?.reset(), [controller?.name, controller?.contact]);

	const save = async (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (saving) return;
		const data = new FormData(event.currentTarget);
		setSaving(true);
		setFailure(undefined);
		onSaved(false);
		try {
			await owner("POST", `forms/${encodeURIComponent(formId)}/controller`, {
				name: String(data.get("name")),
				contact: String(data.get("contact")),
				shown: definitionHash,
			});
			onSaved(true);
			await router.invalidate();
		} catch (error) {
			setFailure(refusalText(error).message);
		}
		setSaving(false);
	};

	return (
		<form ref={fields} onSubmit={(event) => void save(event)} className="flex flex-col gap-3">
			<label className="flex flex-col gap-1.5 font-medium">
				{t.controllerName}
				<input
					name="name"
					required
					maxLength={200}
					defaultValue={controller?.name ?? ""}
					className={field}
				/>
			</label>
			<label className="flex flex-col gap-1.5 font-medium">
				{t.controllerContact}
				<input
					name="contact"
					required
					maxLength={300}
					defaultValue={controller?.contact ?? ""}
					className={field}
				/>
			</label>
			<p className="text-sm text-muted-foreground">{t.controllerNote}</p>
			{failure && (
				<p role="alert" className="font-medium text-destructive">
					{failure}
				</p>
			)}
			{/* Always there, so that its words are read when they come. */}
			<p role="status" className={saved ? "font-medium" : "sr-only"}>
				{saved && t.controllerSaved}
			</p>
			{/* Not `disabled` while saving, which would drop the focus; `save` refuses a second press. */}
			<LiveButton
				type="submit"
				variant="outline"
				className="self-start aria-disabled:opacity-50"
				aria-disabled={saving || undefined}
			>
				{t.controllerSave}
			</LiveButton>
		</form>
	);
}

function SettingsPage() {
	const {
		id,
		state,
		controller,
		withdrawal,
		versions,
		entryMode,
		entryActive,
		entryExpiresAt,
		entryGeneration,
		definitionHash,
		privateEntryEnabled,
	} = form.useLoaderData();
	const { keys, holds } = Route.useLoaderData();
	const router = useRouter();
	const [busy, setBusy] = useState(false);
	const [failure, setFailure] = useState<string>();
	const [controllerSaved, setControllerSaved] = useState(false);
	/** A new link, and the generation it ended. */
	const [issued, setIssued] = useState<{ link: string; ended: number }>();
	// Only beside the state it belongs to: with the old one still shown, the buttons would act on the old link.
	const issuedLink = issued && issued.ended !== entryGeneration ? issued.link : undefined;
	const [entryFailure, setEntryFailure] = useState<string>();
	/** What was saved while a private link worked: the save may have ended it. */
	const [savedOverLink, setSavedOverLink] = useState<"controller" | "definition">();
	const stopped = (what: "controller" | "definition") =>
		savedOverLink === what &&
		entryMode === "by-link" &&
		!entryActive && (
			<p role="status" className="rounded-lg border px-4 py-3 font-medium">
				{t.entryStopped}
			</p>
		);
	const changeEntry = async (action: "open" | "issue" | "revoke") => {
		setEntryFailure(undefined);
		setIssued(undefined);
		setSavedOverLink(undefined);
		try {
			const result = v.parse(
				v.object({ link: v.optional(v.string()) }),
				await owner("POST", `forms/${encodeURIComponent(id)}/entry`, {
					action,
					generation: entryGeneration,
				}),
			);
			if (result.link) setIssued({ link: result.link, ended: entryGeneration });
			await router.invalidate();
		} catch (error) {
			setEntryFailure(refusalText(error).message);
			// So that the page shows how entry stands, and the next press is about that.
			await router.invalidate();
			return false;
		}
	};

	const setState = async (next: "open" | "closed") => {
		await owner("POST", `forms/${encodeURIComponent(id)}/state`, { state: next });
		await router.invalidate();
	};

	const open = async () => {
		setBusy(true);
		setFailure(undefined);
		// In the server's words when it has any: it says what the form is missing.
		await setState("open").catch((error: unknown) => setFailure(refusalText(error).message));
		setBusy(false);
	};

	return (
		<>
			<section className="flex flex-col gap-3">
				<h2 className="text-lg font-semibold">{t.entryTitle}</h2>
				<p>{entryMode === "open" ? t.entryOpen : t.entryByLink}</p>
				{entryMode === "by-link" && !entryActive && <p>{t.entryRevoked}</p>}
				{entryMode === "by-link" && entryActive && entryExpiresAt !== null && (
					<p>{t.entryUntil(moment(entryExpiresAt))}</p>
				)}
				{(privateEntryEnabled || entryMode === "by-link") && (
					<div className="flex flex-wrap gap-2">
						{/* Where a link works now, a new one ends it, so this asks first. */}
						{entryMode === "by-link" && entryActive ? (
							<ConfirmButton
								variant="primary"
								label={t.entryIssue}
								title={t.entryRotateTitle}
								confirmLabel={t.entryRotateConfirm}
								done={strings.done.linkIssued}
								onConfirm={() => changeEntry("issue")}
							>
								<p>{t.entryRotateBody}</p>
							</ConfirmButton>
						) : (
							<LiveButton type="button" onClick={() => void changeEntry("issue")}>
								{t.entryIssue}
							</LiveButton>
						)}
						{entryMode === "by-link" && (
							<>
								<ConfirmButton
									label={t.entryRevoke}
									title={t.entryRevokeTitle}
									confirmLabel={t.entryRevoke}
									done={strings.done.linkRevoked}
									onConfirm={() => changeEntry("revoke")}
								>
									<p>{t.entryRevokeBody}</p>
								</ConfirmButton>
								<ConfirmButton
									label={t.entryMakeOpen}
									title={t.entryMakeOpenTitle}
									confirmLabel={t.entryMakeOpen}
									done={strings.done.entryOpened}
									onConfirm={() => changeEntry("open")}
								>
									<p>{t.entryMakeOpenBody}</p>
								</ConfirmButton>
							</>
						)}
					</div>
				)}
				{issuedLink && (
					<label className="flex flex-col gap-2">
						{t.entryLink}
						<input
							readOnly
							value={issuedLink}
							onFocus={(event) => event.currentTarget.select()}
							className={field}
						/>
					</label>
				)}
				{entryFailure && <p role="alert">{entryFailure}</p>}
			</section>
			<section className="flex flex-col gap-3">
				<h2 className="text-lg font-semibold">{t.stateTitle}</h2>
				<p>{t[state]}</p>
				{!controller && state !== "open" && (
					<p role="status" className="rounded-lg border px-4 py-3 font-medium">
						{t.controllerMissing}
					</p>
				)}
				{state === "open" ? (
					<div>
						<ConfirmButton
							label={t.closeIt}
							title={t.closeTitle}
							confirmLabel={t.closeIt}
							done={strings.done.closed}
							onConfirm={() => setState("closed")}
						>
							<p>{t.closeBody}</p>
						</ConfirmButton>
					</div>
				) : (
					<LiveButton
						className="self-start"
						disabled={busy || !controller}
						onClick={() => void open()}
					>
						{t.openIt}
					</LiveButton>
				)}
				{failure && (
					<p role="alert" className="font-medium text-destructive">
						{failure}
					</p>
				)}
			</section>

			<section className="flex flex-col gap-3">
				<h2 className="text-lg font-semibold">{t.controllerTitle}</h2>
				<p className="text-sm text-muted-foreground">{t.controllerLead}</p>
				<ControllerForm
					formId={id}
					definitionHash={definitionHash}
					controller={controller}
					saved={controllerSaved}
					onSaved={(saved) => {
						setControllerSaved(saved);
						if (saved && entryActive) setSavedOverLink("controller");
					}}
				/>
				{stopped("controller")}
				{state !== "draft" && (
					<a
						href={storedAddress(id)}
						target="_blank"
						rel="noopener"
						className="inline-flex min-h-11 items-center self-start text-sm underline underline-offset-4"
					>
						{t.storedLink}
					</a>
				)}
			</section>

			<section className="flex flex-col gap-3">
				<h2 className="text-lg font-semibold">{t.withdrawalTitle}</h2>
				<p>{t.withdrawal[withdrawal]}</p>
				<p className="text-sm text-muted-foreground">{t.withdrawalHow}</p>
			</section>

			<section className="flex flex-col gap-3">
				<h2 className="text-lg font-semibold">{t.versionsTitle}</h2>
				<p className="text-sm text-muted-foreground">{t.versionsLead}</p>
				<ul className="flex flex-col gap-2">
					{versions.map((version) => (
						<li key={version.hash} className="rounded-lg border px-4 py-3">
							<p className="font-medium break-words">
								{t.version(version.hash)} · {version.title}
							</p>
							<p className="text-sm text-muted-foreground">
								{strings.owner.counts(version.started, version.completed)}
								{version.withdrawn > 0 && (
									<span data-withdrawn={version.withdrawn}>
										{" "}
										· {t.withdrawn(version.withdrawn)}
									</span>
								)}
								{version.current && ` · ${t.current}`}
							</p>
						</li>
					))}
				</ul>
				{versions.some((version) => version.withdrawn > 0) && (
					<p className="text-sm text-muted-foreground">{t.withdrawnNote}</p>
				)}
			</section>

			<section className="flex flex-col gap-3">
				<h2 className="text-lg font-semibold">{t.replaceTitle}</h2>
				<p className="text-sm text-muted-foreground">{t.replaceLead}</p>
				<BringIn
					acceptLabel={strings.owner.bringIn.replace}
					done={t.replaced}
					onAccept={async (definition) => {
						setSavedOverLink(undefined);
						await owner("POST", `forms/${encodeURIComponent(id)}/definition`, {
							definition,
							shown: definitionHash,
						});
						if (entryActive) setSavedOverLink("definition");
						await router.invalidate();
					}}
				/>
				{stopped("definition")}
			</section>

			<section className="flex flex-col gap-3">
				<h2 className="text-lg font-semibold">{t.keysTitle}</h2>
				<p className="text-sm text-muted-foreground">{t.keysLead}</p>
				{keys.length === 0 ? (
					<p>{t.keysNone}</p>
				) : (
					<ul className="flex flex-col gap-2">
						{keys.map((key) => (
							<li
								key={key.id}
								className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-4 py-3"
							>
								<div>
									<p className="font-medium break-all">{t.keyName(key.prefix)}</p>
									<p className="text-sm text-muted-foreground">
										{t.keyMade(moment(key.createdAt))}
									</p>
								</div>
								<ConfirmButton
									label={t.keyEnd}
									title={t.keyEndTitle}
									confirmLabel={t.keyEnd}
									done={strings.done.keyEnded}
									onConfirm={async () => {
										await owner(
											"DELETE",
											`forms/${encodeURIComponent(id)}/machine-keys/${encodeURIComponent(key.id)}`,
										);
										await router.invalidate();
									}}
								>
									<p>{t.keyEndBody(key.prefix)}</p>
								</ConfirmButton>
							</li>
						))}
					</ul>
				)}
			</section>

			<section className="flex flex-col gap-3">
				<h2 className="text-lg font-semibold">{t.deleteTitle}</h2>
				<p>{t.deleteLead(holds.responses, holds.answers, holds.detached)}</p>
				{/* While the form is open the button is always there: leaving it out when nothing
				    is kept apart would say what the line above does not. */}
				{(holds.detached === null || holds.responses + holds.detached > 0) && (
					<div>
						<ConfirmButton
							label={t.deleteAll}
							title={t.deleteAllTitle}
							confirmLabel={t.deleteAllConfirm(holds.responses)}
							done={strings.done.deleted}
							onConfirm={async () => {
								try {
									await owner("DELETE", `forms/${encodeURIComponent(id)}/responses`, {
										shown: holds.responses,
									});
								} finally {
									// A refusal too: the dialog then asks about what the form holds now.
									await router.invalidate();
								}
							}}
						>
							<p>{t.deleteLead(holds.responses, holds.answers, holds.detached)}</p>
							<p>{t.deleteAllBody}</p>
						</ConfirmButton>
					</div>
				)}
			</section>

			<section className="flex flex-col gap-3">
				<h2 className="text-lg font-semibold">{t.deleteFormTitle}</h2>
				<p>{t.deleteFormLead}</p>
				<div>
					<ConfirmButton
						label={t.deleteForm}
						title={t.deleteFormDialog}
						confirmLabel={t.deleteFormConfirm}
						done={strings.done.deleted}
						typed={{ label: t.deleteFormType(id), expected: id }}
						onConfirm={async (confirm) => {
							try {
								await owner("DELETE", `forms/${encodeURIComponent(id)}`, {
									confirm,
									shown: holds.responses,
								});
							} catch (error) {
								await router.invalidate();
								throw error;
							}
							// The form's own pages are gone with it.
							await router.navigate({ to: "/forms" });
						}}
					>
						<p>
							{t.deleteFormHolds(holds.responses, holds.answers, holds.detached, versions.length)}
						</p>
						<p>{t.deleteFormBody}</p>
					</ConfirmButton>
				</div>
			</section>
		</>
	);
}
