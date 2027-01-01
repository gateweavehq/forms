import { type AnswerValue, definitionSchema, responseAnswersSchema } from "@gateweave/forms-schema";
import * as v from "valibot";
import type { DeviceClass } from "./device";

/** A request the server refused or that never reached it. `status` is 0 when there was no answer. */
export class RequestFailed extends Error {
	/** What the server said besides the status, from its JSON body: empty when it said nothing. */
	constructor(
		readonly status: number,
		readonly details: Record<string, unknown> = {},
	) {
		super(`The request failed (${status || "no answer"})`);
	}
}

/**
 * Whether a request may have been done although no reply said so: the reply was lost, or the
 * server failed on the way. A refusal was not done.
 */
export function mayHaveHappened(error: unknown): boolean {
	if (!(error instanceof RequestFailed)) return true;
	return error.status === 0 || error.status === 408 || error.status >= 500;
}

/** Why a response could not be finished, as far as the page needs to know to say what to do. */
export type FinishProblem =
	/** Questions that need an answer have none: the keys of their steps, in the flow's order. */
	| { kind: "missing"; steps: string[] }
	/** The response is no longer there: its answers were deleted. */
	| { kind: "gone" }
	/** The answers or the copy shown changed while finishing: the page must load them again. */
	| { kind: "changed" }
	/** No answer, or one that says to try again later: only this is about the connection. */
	| { kind: "connection" }
	/** Anything else the server would not do. Trying again will not help. */
	| { kind: "refused" };

/** Reads what `completeResponse` threw. */
export function finishProblem(error: unknown): FinishProblem {
	if (!(error instanceof RequestFailed)) return { kind: "connection" };
	const { status, details } = error;
	if (status === 0 || status === 408 || status === 429 || status >= 500) {
		return { kind: "connection" };
	}
	if (status === 404) return { kind: "gone" };
	if (status === 409) return { kind: "changed" };
	const missing = details.missing;
	if (
		status === 422 &&
		Array.isArray(missing) &&
		missing.length > 0 &&
		missing.every((step) => typeof step === "string")
	) {
		return { kind: "missing", steps: missing };
	}
	return { kind: "refused" };
}

const filled = v.pipe(v.string(), v.minCodePoints(1));
const startedSchema = v.object({ id: filled, secret: filled });
const SHARE_FRAGMENT = /^([A-Za-z0-9_-]{43})\.([a-f0-9]{64})\.(\d{1,10})\.([A-Za-z0-9_-]{43})$/;
const shares = new Map<string, string>();

function entryFragment(formId: string): string {
	if (typeof window === "undefined") return "";
	const fragment = window.location.hash.slice(1);
	if (SHARE_FRAGMENT.test(fragment)) {
		shares.set(formId, fragment);
		try {
			window.sessionStorage.setItem(`forms-share:${formId}`, fragment);
		} catch {
			// The link also works for this document when browser storage is unavailable.
		}
		return fragment;
	}
	const remembered = shares.get(formId);
	if (remembered) return remembered;
	try {
		const stored = window.sessionStorage.getItem(`forms-share:${formId}`) ?? "";
		return SHARE_FRAGMENT.test(stored) ? stored : "";
	} catch {
		return "";
	}
}

export interface ReviewedEntry {
	version: string;
	token: string;
	fragment: string;
}

const strings = v.array(v.string());
const disclosureSchema = v.object({
	title: v.string(),
	form: v.optional(v.string()),
	version: v.optional(v.string()),
	consent: v.nullish(definitionSchema.entries.consent.wrapped),
	controller: v.nullable(v.object({ name: v.string(), contact: v.string() })),
	withdrawal: v.picklist(["until-closed", "until-complete"]),
	keepsApart: v.boolean(),
	embed: v.nullish(definitionSchema.entries.embed.wrapped),
	feedback: v.boolean(),
	columns: v.object({
		response: strings,
		answer: strings,
		responseSave: strings,
		detachedAnswer: strings,
		feedbackPreview: strings,
		feedbackOutbox: strings,
	}),
	historyDays: v.number(),
});

export async function loadDisclosures(formId: string, version?: string) {
	const privateFragment = /^r\.([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{43})$/.exec(
		window.location.hash.slice(1),
	);
	if (version && privateFragment) {
		try {
			const privateData = v.parse(
				disclosureSchema,
				await send(`/api/responses/${encodeURIComponent(privateFragment[1] ?? "")}/disclosures`, {
					headers: { Authorization: `Bearer ${privateFragment[2] ?? ""}` },
				}),
			);
			if (privateData.form === formId && privateData.version === version) return privateData;
		} catch {
			/* The public share link may still allow this version. */
		}
	}
	try {
		const path = `/api/forms/${encodeURIComponent(formId)}/disclosures${version ? `?v=${encodeURIComponent(version)}` : ""}`;
		const token = SHARE_FRAGMENT.exec(entryFragment(formId))?.[1];
		return v.parse(
			disclosureSchema,
			await send(path, {
				headers: token ? { Authorization: `Bearer ${token}` } : {},
			}),
		);
	} catch (error) {
		if (error instanceof RequestFailed && error.status === 404) return undefined;
		throw error;
	}
}

export async function loadEntry(formId: string) {
	try {
		const fragment = entryFragment(formId);
		const token = SHARE_FRAGMENT.exec(fragment)?.[1];
		if (!token) return undefined;
		const data = await send(`/api/forms/${encodeURIComponent(formId)}/entry`, {
			headers: { Authorization: `Bearer ${token}` },
		});
		const entry = v.parse(
			v.object({
				state: v.picklist(["open", "closed"]),
				definition: definitionSchema,
				version: v.string(),
				turnstileSiteKey: v.nullable(v.string()),
			}),
			data,
		);
		return {
			...entry,
			review: { version: entry.version, token, fragment } satisfies ReviewedEntry,
		};
	} catch (error) {
		if (error instanceof RequestFailed && error.status === 404) return undefined;
		throw error;
	}
}

const responseSchema = v.object({
	form: v.string(),
	answers: responseAnswersSchema,
	position: v.nullable(v.string()),
	completed: v.boolean(),
	/** Whether the server would take the answers back if asked now. It decides again when asked. */
	canWithdraw: v.boolean(),
	/** Names the wording the response began under. */
	version: v.string(),
	formChanged: v.boolean(),
	/** The definition the response started under, when the form has changed since. */
	definition: v.nullable(definitionSchema),
});

export type Started = v.InferOutput<typeof startedSchema>;
export type ResponseState = v.InferOutput<typeof responseSchema>;

/** What is sent as the person moves: an answer as it is given, and where they are now. */
export interface Progress {
	answer?: {
		question: string;
		item?: string;
		value: AnswerValue | null;
		activeMs: number;
	};
	position?: string;
	/**
	 * The mark of this save, which the queue gives it (`saveMark`): the same however often it is
	 * sent, so that the server adds an answer's time once when a reply was lost on the way back.
	 * It travels in a header (`sendProgress`), never in the body.
	 */
	save?: string;
	/**
	 * What the page held for this question before the save, so that a save left unsent can tell
	 * whether a newer answer has arrived since (`stillCurrent`). It never leaves the browser.
	 */
	replaced?: AnswerValue | null;
}

/**
 * A mark for one save of an answer: 16 random bytes, as text. Random and not a count, because
 * a count would have to be agreed: the same response can be open on two devices, each
 * counting for itself, and a page that is loaded again would have to find out where the last
 * one stopped. Not a time either: a device's clock can be wrong, or the same as another's. A
 * random mark needs nothing kept and nothing asked, and says nothing about the device.
 */
export function saveMark(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(16));
	return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * A mark for one send of answers kept apart. The leading `x` keeps it out of the response
 * saves' hexadecimal namespace even if the same random bytes were ever used again.
 */
export function detachedSaveMark(): string {
	return `x${saveMark()}`;
}

/** The fields of a refusal's JSON body, or none when it has no such body. */
async function refusalDetails(response: Response): Promise<Record<string, unknown>> {
	try {
		const body: unknown = await response.json();
		return typeof body === "object" && body !== null && !Array.isArray(body)
			? (body as Record<string, unknown>)
			: {};
	} catch {
		return {};
	}
}

async function send(path: string, init: RequestInit): Promise<unknown> {
	let response: Response;
	try {
		response = await fetch(path, init);
	} catch {
		throw new RequestFailed(0);
	}
	if (!response.ok) throw new RequestFailed(response.status, await refusalDetails(response));
	return response.json();
}

function post(
	path: string,
	body: unknown,
	secret?: string,
	headers: Record<string, string> = {},
	options?: Pick<RequestInit, "credentials" | "referrerPolicy">,
): Promise<unknown> {
	return send(path, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			// In a header, not the address: addresses end up in logs and histories.
			...(secret ? { Authorization: `Bearer ${secret}` } : {}),
			...headers,
		},
		body: JSON.stringify(body),
		...options,
		// Lets an answer given just before the tab closes still arrive.
		keepalive: true,
	});
}

export async function startResponse(
	formId: string,
	device: DeviceClass,
	consent: boolean,
	turnstile?: string,
	review?: ReviewedEntry,
	embed?: { version: string; context?: Record<string, string> },
	mark?: string,
): Promise<Started> {
	const path = `/api/forms/${encodeURIComponent(formId)}/responses`;
	return v.parse(
		startedSchema,
		await post(
			path,
			{
				device,
				...(consent ? { consent } : {}),
				...(turnstile ? { turnstile } : {}),
			},
			review?.token,
			{
				...(review ? { "X-Form-Version": review.version } : {}),
				...(embed ? { "X-Embed-Version": embed.version } : {}),
				...(embed?.context ? { "X-Embed-Context": JSON.stringify(embed.context) } : {}),
				...(mark ? { "X-Start": mark } : {}),
			},
		),
	);
}

/** A response's answers and position, or nothing when the id or the secret is not right. */
export async function loadResponse(id: string, secret: string): Promise<ResponseState | undefined> {
	try {
		const data = await send(`/api/responses/${encodeURIComponent(id)}`, {
			headers: { Authorization: `Bearer ${secret}`, "X-Definition": "1" },
		});
		return v.parse(responseSchema, data);
	} catch (error) {
		if (error instanceof RequestFailed && error.status === 404) return undefined;
		throw error;
	}
}

/**
 * Sends one save. Its mark goes in a header and the body is what it has always been: the
 * server reads the body strictly, and one from before the marks would refuse a key it does not
 * know, which the queue takes for an answer that cannot be stored and drops. A page and the
 * Worker that answers it can be of different versions while a deployment rolls out or back. A
 * header an older Worker does not know is ignored, and the save is stored as it always was.
 */
export async function sendProgress(id: string, secret: string, progress: Progress): Promise<void> {
	const { save, replaced: _kept, ...body } = progress;
	await post(
		`/api/responses/${encodeURIComponent(id)}/progress`,
		body,
		secret,
		save === undefined ? {} : { "X-Save": save },
	);
}

const completedSchema = v.object({
	canWithdraw: v.boolean(),
	already: v.optional(v.boolean()),
});

/** Closes the response. Says whether the answers can still be taken back from then on. */
export async function completeResponse(
	id: string,
	secret: string,
): Promise<{ canWithdraw: boolean; already?: boolean | undefined }> {
	return v.parse(
		completedSchema,
		await post(`/api/responses/${encodeURIComponent(id)}/complete`, {}, secret),
	);
}

/**
 * Withdraws a response: the server deletes it and its answers. Refused with 404 when the form
 * has closed (or the response is gone), and with 409 for a form that lets go of nothing once a
 * response is complete.
 */
export async function withdrawResponse(id: string, secret: string): Promise<void> {
	try {
		await send(`/api/responses/${encodeURIComponent(id)}`, {
			method: "DELETE",
			headers: { Authorization: `Bearer ${secret}` },
		});
	} catch (error) {
		// The server may have deleted the response and lost the reply. Ask for it before saying
		// the deletion failed: when nothing comes back, the withdrawal the person asked for did happen.
		try {
			if ((await loadResponse(id, secret)) === undefined) return;
		} catch {
			// The first failure is the one to show: a lost reply must not turn into a false failure.
		}
		throw error;
	}
}

/**
 * Sends the answers a form keeps apart. Nothing in the request names the response. The mark
 * travels in a header rather than the strictly read body, for the same rollout reason as a save's.
 */
export async function sendDetached(
	formId: string,
	answers: Record<string, AnswerValue>,
	save: string,
	version?: string,
): Promise<void> {
	const share = SHARE_FRAGMENT.exec(entryFragment(formId));
	const [, , hash, generation, token] = share ?? [];
	const scoped = token && hash === version && hash && generation;
	await post(
		`/api/forms/${encodeURIComponent(formId)}/detached`,
		{ answers },
		scoped ? token : undefined,
		{
			"X-Detached-Save": save,
			...(version ? { "X-Detached-Version": version } : {}),
			...(scoped ? { "X-Detached-Generation": generation } : {}),
		},
		{ credentials: "omit", referrerPolicy: "no-referrer" },
	);
}
