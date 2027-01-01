import {
	acceptedEmbedContext,
	type Definition,
	type EmbedContext,
	withdrawalOf,
} from "@gateweave/forms-schema";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";
import {
	loadResponse,
	RequestFailed,
	type ReviewedEntry,
	saveMark,
	startResponse,
} from "#/lib/client";
import { cn } from "#/lib/cn";
import { deviceClass } from "#/lib/device";
import {
	forgetResponse,
	rememberedResponse,
	rememberResponse,
	responseAddress,
	type SavedResponse,
} from "#/lib/local";
import { strings } from "#/lib/strings";
import { AboutForm } from "./about-form";
import { MadeWith } from "./card-frame";
import { ConfirmDialog } from "./confirm-dialog";
import { RichTextView } from "./rich-text";
import { Turnstile } from "./turnstile";
import { Button } from "./ui/button";
import { consentAddress } from "./your-answers";

/**
 * A form's first page: its title, and its consent when it has one. Nothing is stored and no
 * question is shown until the person agrees and starts; that is when their response is made.
 */
export function StartPage({
	definition,
	closed = false,
	turnstileSiteKey,
	review,
	embedVersion,
	respondentOrigin,
}: {
	definition: Definition;
	/** The form takes no new responses. One already begun on this device can still be finished. */
	closed?: boolean;
	/** The demo's Turnstile key. Where it is set, Start waits for the token it makes. */
	turnstileSiteKey?: string | null;
	review?: ReviewedEntry;
	embedVersion?: string;
	respondentOrigin?: string;
}) {
	const navigate = useNavigate();
	const { consent } = definition;
	const [problem, setProblem] = useState<string>();
	const [starting, setStarting] = useState(false);
	const [saved, setSaved] = useState<SavedResponse>();
	// The page arrives as HTML before its script runs. Until then a press on Start would submit
	// the form the browser's own way and reload the page, so the button waits for the script.
	const [ready, setReady] = useState(false);
	const [turnstileToken, setTurnstileToken] = useState<string>();
	const [turnstileReset, setTurnstileReset] = useState(0);
	const [turnstileFailed, setTurnstileFailed] = useState(false);
	const box = useRef<HTMLInputElement>(null);
	const problemId = useId();
	const [embedded, setEmbedded] = useState(false);
	const [context, setContext] = useState<EmbedContext>();
	const accepted = useRef<EmbedContext | undefined>(undefined);
	const frozen = useRef(false);
	const surface = useRef<HTMLElement>(null);
	const againDialog = useRef<HTMLDialogElement>(null);
	/** The address of the response a new one would take this browser's place of. */
	const [earlier, setEarlier] = useState("");

	useEffect(() => {
		if (
			!definition.embed ||
			window.location.origin !== respondentOrigin ||
			window.parent === window
		)
			return;
		setEmbedded(true);
		const host = definition.embed.origin;
		const parent = window.parent;
		const nonce = crypto.randomUUID();
		const receive = (event: MessageEvent) => {
			if (event.source !== parent || event.origin !== host || frozen.current || accepted.current)
				return;
			if (event.data?.version !== 1 || event.data?.type !== "context" || event.data.nonce !== nonce)
				return;
			const value = acceptedEmbedContext(definition, event.data.context);
			if (!value) return;
			accepted.current = value;
			setContext(value);
		};
		window.addEventListener("message", receive);
		parent.postMessage({ version: 1, type: "ready", nonce }, host);
		const observer = new ResizeObserver(() => {
			const height = Math.ceil(surface.current?.scrollHeight ?? 0);
			if (height > 0)
				parent.postMessage({ version: 1, type: "size", height: Math.min(height, 2400) }, host);
		});
		if (surface.current) observer.observe(surface.current);
		return () => {
			observer.disconnect();
			window.removeEventListener("message", receive);
		};
	}, [definition, respondentOrigin]);

	// Read after the page has loaded: the server does not know what this browser remembers.
	useEffect(() => {
		const remembered = rememberedResponse(definition.id);
		setSaved(remembered);
		setReady(true);
		if (!remembered) return;
		// Answers deleted since are not offered as kept. Without a connection, nothing is decided.
		loadResponse(remembered.id, remembered.secret).then(
			(response) => {
				if (response) return;
				forgetResponse(definition.id, remembered.id);
				setSaved(undefined);
			},
			() => {},
		);
	}, [definition.id]);

	const startMark = useRef<string | undefined>(undefined);

	const open = (response: SavedResponse) => {
		if (window.location.origin === respondentOrigin) {
			window.location.assign(
				`/f/${encodeURIComponent(definition.id)}/r/${response.id}#${response.secret}`,
			);
			return;
		}
		return navigate({
			to: "/f/$form/r/$response",
			params: { form: definition.id, response: response.id },
			hash: response.secret,
		});
	};

	const start = async (agreed: boolean) => {
		if (consent && !box.current?.checked) {
			setProblem(strings.start.consentNeeded);
			box.current?.focus();
			return;
		}
		if (turnstileSiteKey && !turnstileToken) {
			if (turnstileFailed) {
				setTurnstileFailed(false);
				setTurnstileReset((reset) => reset + 1);
			}
			setProblem(strings.start.turnstileNeeded);
			return;
		}
		// Read now, not when the page loaded: another tab may have started one since.
		const held = rememberedResponse(definition.id);
		if (held && !agreed) {
			setEarlier(`${window.location.origin}${responseAddress(definition.id, held)}`);
			againDialog.current?.showModal();
			return;
		}
		setStarting(true);
		frozen.current = true;
		// One mark for this opened form, kept until a start is answered: the same press sent
		// again gets the same response.
		startMark.current ??= saveMark();
		setProblem(undefined);
		try {
			const started = await startResponse(
				definition.id,
				deviceClass(window.innerWidth),
				consent !== undefined,
				turnstileToken,
				review,
				window.location.origin === respondentOrigin && embedVersion
					? { version: embedVersion, context }
					: undefined,
				startMark.current,
			);
			// The next press, on a page the browser brought back, is another start.
			startMark.current = undefined;
			rememberResponse(definition.id, started);
			await open(started);
		} catch (error) {
			const status = error instanceof RequestFailed ? error.status : 0;
			// The form was closed or removed since this page loaded: the route says which. The demo
			// also answers 403 for its check that a person is starting, which stays on this page.
			if (status === 404 || (status === 403 && !turnstileSiteKey)) {
				window.location.reload();
				return;
			}
			setStarting(false);
			setTurnstileToken(undefined);
			// A token is good once, so a start that failed gets the widget again for the next one.
			setTurnstileReset((reset) => reset + 1);
			const busy = error instanceof RequestFailed && error.status === 429;
			const network =
				error instanceof RequestFailed && error.status === 429 && error.details.limit === "network";
			setProblem(
				network ? strings.start.busyNetwork : busy ? strings.start.busy : strings.start.failed,
			);
		}
	};

	const startButton = (
		<Button
			type="submit"
			variant={saved ? "outline" : "primary"}
			className={cn("min-h-12 w-full sm:w-auto sm:min-w-32", saved && "bg-card")}
			disabled={!ready || starting}
		>
			{saved ? strings.start.again : strings.start.begin}
		</Button>
	);

	// The same page as a card's: the form on a surface, and under it a bar that stays where a
	// thumb is on a phone, whichever hand holds it, so its buttons take the bar's whole width.
	return (
		<div className="min-h-svh overflow-x-clip bg-page">
			<main
				ref={surface}
				className="mx-auto flex min-h-svh w-full max-w-xl flex-col px-2 pt-2 sm:px-6 sm:py-10"
			>
				<form
					className="flex flex-1 flex-col"
					onSubmit={(event) => {
						event.preventDefault();
						void start(false);
					}}
					noValidate
				>
					{/* A page with little on it stands in the middle of a phone, not in its top corner. */}
					<div className="my-auto flex flex-col gap-5 rounded-xl border bg-card p-5 text-card-foreground shadow-xs sm:my-0 sm:gap-6 sm:p-8">
						<h1
							dir="auto"
							className="text-3xl font-semibold tracking-tight text-balance break-words text-start"
						>
							{definition.title}
						</h1>
						{embedded && (
							<section className="flex flex-col gap-2 rounded-lg bg-accent p-3 text-sm">
								<p>{strings.embed.purpose}</p>
								{context &&
									Object.entries(context).map(([key, value]) => (
										<p key={key} className="break-words">
											{strings.embed.fields[key as keyof EmbedContext]}: <bdi>{value}</bdi>
										</p>
									))}
								<button
									type="button"
									className="min-h-11 self-start underline"
									onClick={() =>
										window.parent.postMessage(
											{ version: 1, type: "close" },
											definition.embed?.origin ?? "",
										)
									}
								>
									{strings.embed.close}
								</button>
							</section>
						)}
						{saved && (
							<section className="flex flex-col gap-1 rounded-lg bg-accent px-4 py-3">
								<h2 className="font-semibold">{strings.start.resumeTitle}</h2>
								{!closed && (
									<p className="text-sm text-muted-foreground">{strings.start.startOver}</p>
								)}
								<Button
									variant="outline"
									className="mt-2 self-start bg-card"
									onClick={() => {
										forgetResponse(definition.id, saved.id);
										setSaved(undefined);
									}}
								>
									{strings.start.forget}
								</Button>
								<p className="text-sm text-muted-foreground">{strings.start.forgetNote}</p>
							</section>
						)}
						{closed ? (
							<p role="status" className="font-medium">
								{strings.start.closed}
							</p>
						) : consent ? (
							<>
								{consent.title && (
									<h2 dir="auto" className="text-xl font-semibold text-start">
										{consent.title}
									</h2>
								)}
								<RichTextView text={consent.text} />
								<a
									href={consentAddress(definition.id, undefined, review?.fragment)}
									target={embedded ? "_self" : "_blank"}
									rel="noopener"
									className="inline-flex min-h-11 items-center self-start text-sm text-muted-foreground underline underline-offset-4"
								>
									{strings.start.consentCopy}
								</a>
								<label className="flex min-h-12 cursor-pointer items-start gap-3 rounded-lg border border-input bg-card px-4 py-3 has-checked:border-foreground has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring">
									{/* Its state stays in the box itself, so a tick made before the script ran counts. */}
									<input
										ref={box}
										type="checkbox"
										className="mt-0.5 size-5 shrink-0 accent-foreground"
										aria-describedby={problem ? problemId : undefined}
										onChange={() => setProblem(undefined)}
									/>
									<span dir="auto" className="min-w-0 break-words text-start">
										{consent.statement}
									</span>
								</label>
							</>
						) : (
							<p className="text-muted-foreground">{strings.start.saved}</p>
						)}
						{!closed && turnstileSiteKey && (
							<Turnstile
								key={turnstileReset}
								siteKey={turnstileSiteKey}
								onToken={(token) => {
									setTurnstileToken(token);
									if (token) setTurnstileFailed(false);
								}}
								onProblem={() => {
									setTurnstileToken(undefined);
									setTurnstileFailed(true);
									setProblem(strings.start.turnstileFailed);
								}}
							/>
						)}
						{problem && (
							<p id={problemId} role="alert" className="font-medium text-destructive">
								{problem}
							</p>
						)}
						{/* On a closed form too: someone who answered may be looking for whom to ask. */}
						<AboutForm
							fragment={review?.fragment}
							formId={definition.id}
							controller={definition.controller}
							withdrawal={withdrawalOf(definition)}
							closed={closed}
							className="border-t pt-4"
						/>
					</div>
					<MadeWith className="sm:hidden" />
					{/* A closed form with nothing begun on this device has nothing to press. */}
					<div
						data-bar
						hidden={closed && !saved}
						className="card-bar -mx-2 flex flex-col gap-2 bg-page px-2 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] sm:mx-0 sm:flex-row-reverse sm:justify-start sm:gap-3 sm:bg-transparent sm:px-0 sm:pt-4 sm:pb-0"
					>
						{saved && (
							<Button
								className="min-h-12 w-full sm:w-auto"
								disabled={starting}
								onClick={() => void open(saved)}
							>
								{strings.start.resume}
							</Button>
						)}
						{!closed && startButton}
					</div>
					<MadeWith className="mt-6 max-sm:hidden" />
				</form>
				<ConfirmDialog
					ref={againDialog}
					title={strings.start.againTitle}
					confirmLabel={strings.start.againConfirm}
					onConfirm={() => {
						againDialog.current?.close();
						void start(true);
					}}
				>
					<p className="text-sm">{strings.start.againBody}</p>
					<label className="flex flex-col gap-1.5 text-sm font-medium">
						{strings.start.againAddress}
						<input
							readOnly
							value={earlier}
							onFocus={(event) => event.currentTarget.select()}
							className="min-h-11 w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-base font-normal pointer-fine:text-sm"
						/>
					</label>
				</ConfirmDialog>
			</main>
		</div>
	);
}
