import { env } from "cloudflare:workers";
import { detachedQuestions, withdrawalOf } from "@gateweave/forms-schema";
import { and, eq } from "drizzle-orm";
import * as v from "valibot";
import { strings } from "../lib/strings";
import { readCapped, TooLarge } from "./body";
import { withinCeiling } from "./ceiling";
import { createDb } from "./db";
import { DatabaseError } from "./db/query-failure";
import { detachedCapability } from "./db/schema";
import { demoMode, turnstileSiteKey } from "./demo";
import { acceptedContext, embedOrigins, exactRegisteredHost } from "./embed";
import { prepareFeedbackPreview } from "./feedback";
import { findForm, findPublicVersion, hasFeedbackConnector } from "./forms";
import { markRespondentFailure } from "./jobs";
import { networkOf } from "./network";
import {
	completeResponse,
	createResponse,
	definitionOf,
	detachedSaveMarkOf,
	findResponse,
	mayWithdraw,
	Refusal,
	type ResponseRow,
	readAnswers,
	saveDetached,
	saveMarkOf,
	saveProgress,
	withdrawResponse,
} from "./responses";
import { detachedMatches, entryMatches } from "./secret";
import type { DetachedAuthority } from "./statements";
import { HISTORY_DAYS, storedColumns } from "./stored";
import { turnstilePasses } from "./turnstile";

/** The most bytes a respondent's request may have. A long text answer is a few kilobytes. */
const MAX_BODY = 64_000;

/** The longest a single visit to a question is believed to have lasted: a day. */
const MAX_ACTIVE_MS = 86_400_000;

const createEntries = {
	device: v.picklist(["phone", "tablet", "desk"]),
	/** Has to be `true` for a form with a consent step: nothing is stored before it is given. */
	consent: v.optional(v.boolean()),
};
const createBody = v.strictObject(createEntries);

const demoCreateBody = v.strictObject({
	...createEntries,
	/** The demo's proof that a browser a person is using started the response. */
	turnstile: v.optional(v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(4096))),
});

/** A string of 1 to `n` characters. */
const text = (n: number) => v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(n));

const progressBody = v.strictObject({
	answer: v.optional(
		v.strictObject({
			question: text(64),
			item: v.optional(text(64)),
			value: v.unknown(),
			// Any number: a time that cannot be is brought into range, not refused. Refusing would
			// throw the answer away with it, over a clock that ran in a tab left open for days.
			activeMs: v.number(),
		}),
	),
	position: v.optional(text(160)),
});

/**
 * The header a save's mark travels in. Not the body, which is strict: a Worker from before the
 * marks would refuse a body with a key it does not know, and the page drops what is refused.
 * While a deployment rolls out or is rolled back, a page and the Worker that answers it can be
 * of different versions, and a header the Worker does not know is one it does not read.
 */
const SAVE_HEADER = "X-Save";
/** A start's mark: the same when the page sends the start again. */
const START_HEADER = "X-Start";

/** The separate mark of one send of answers kept apart. It never shares a response save's mark. */
const DETACHED_SAVE_HEADER = "X-Detached-Save";

// zod's record refused an array; Valibot's would read one as a record of its indexes.
const detachedBody = v.strictObject({
	answers: v.pipe(
		v.unknown(),
		v.check((value) => !Array.isArray(value)),
		v.record(v.pipe(v.string(), v.maxCodePoints(64)), v.unknown()),
	),
});

const feedbackPreviewBody = v.strictObject({ includeNote: v.boolean() });
const completeBody = v.strictObject({
	/** A server-held preview id. Its absence is the explicit no-copy completion path. */
	feedbackPreview: v.optional(text(64)),
});

function json(body: unknown, status = 200): Response {
	// Answers are one person's, and a response's state changes with every tap.
	return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function refuse(status: number, error: string, details: Record<string, unknown> = {}): Response {
	return json({ error, ...details }, status);
}

/** Reads a JSON body of the given shape, or says why it could not. */
async function readBody<Shape>(
	request: Request,
	schema: v.GenericSchema<unknown, Shape>,
): Promise<Shape> {
	// Only a page of this origin can send JSON without the browser asking first, so this also
	// keeps another site's form from posting here.
	if (!request.headers.get("Content-Type")?.startsWith("application/json")) {
		throw new Refusal(415, "Send JSON.");
	}
	let text: string;
	try {
		text = await readCapped(request, MAX_BODY);
	} catch (error) {
		if (error instanceof TooLarge) {
			throw new Refusal(413, "This is more than a form's answer can be.");
		}
		throw error;
	}
	let data: unknown;
	try {
		data = JSON.parse(text);
	} catch {
		throw new Refusal(400, "This is not JSON.");
	}
	const parsed = v.safeParse(schema, data);
	if (!parsed.success) throw new Refusal(400, "This is not what this address takes.");
	return parsed.output;
}

/** Completion takes no body for the explicit no-copy path, or strict JSON when a copy is chosen. */
async function readCompleteBody(request: Request): Promise<v.InferOutput<typeof completeBody>> {
	if (request.headers.get("Content-Type")?.startsWith("application/json")) {
		return readBody(request, completeBody);
	}
	let text: string;
	try {
		text = await readCapped(request, MAX_BODY);
	} catch (error) {
		if (error instanceof TooLarge) {
			throw new Refusal(413, "This is more than a form's answer can be.");
		}
		throw error;
	}
	if (text.length === 0) return {};
	throw new Refusal(415, "Send JSON.");
}

/** The secret a request presents. It travels in a header, never in the address, so no log has it. */
function presentedSecret(request: Request): string {
	const header = request.headers.get("Authorization") ?? "";
	return header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
}

const NOT_FOUND = strings.responseApi.notFound;

interface SaveContext {
	save?: { action: "progress" | "complete"; form: string };
}

const refusalCodes: Partial<Record<number, string>> = {
	400: "invalid-body",
	413: "too-large",
	415: "media-type",
	422: "incomplete",
};

/** Runs a handler and turns a refusal into its answer. Anything else is a fault of ours. */
async function answering(handler: (context: SaveContext) => Promise<Response>): Promise<Response> {
	const context: SaveContext = {};
	try {
		return await handler(context);
	} catch (error) {
		if (error instanceof Refusal && error.status < 500) {
			const reason = refusalCodes[error.status];
			if (context.save && reason) {
				const { action, form } = context.save;
				console.warn(`responses: ${action} ${error.status} ${reason} form=${form}`);
			}
			return refuse(error.status, error.message, error.details);
		}
		const reason = error instanceof DatabaseError ? "DatabaseError" : "server-failure";
		console.error(`responses: ${reason} respondent-api 500`);
		try {
			await markRespondentFailure(createDb(env.DB));
		} catch {
			// A failed write must not mask this response. Health also checks writes directly.
		}
		if (error instanceof Refusal) return refuse(error.status, error.message, error.details);
		return refuse(500, "Something went wrong on our side. Your earlier answers are safe.");
	}
}

/**
 * One network's count within one form's. Cloudflare writes `CF-Connecting-IP` on the requests it
 * passes on; `X-Forwarded-For` is never read. Without the edge-written header there is no network
 * to count, so the network counter is not read and the form's own ceiling still is. The address is
 * only the counter's key: it is neither stored nor logged, and IPv6 is cut to the /64 a provider
 * usually gives one network.
 */
function senderKey(request: Request, formId: string): string | undefined {
	const network = networkOf(request.headers.get("CF-Connecting-IP"));
	return network ? JSON.stringify([formId, network]) : undefined;
}

/**
 * Saves one response may send a minute, per Cloudflare location. A page saves once for each answer
 * given and each step, so a person stays far below it. A page that sends what waited offline, and
 * meets it, sends the rest a little later.
 */
async function withinSaveCeiling(responseId: string): Promise<void> {
	await withinCeiling(
		env.SAVE_LIMIT,
		responseId,
		"Too many saves for this response. Wait a minute and try again.",
	);
}

async function formOf(id: string) {
	const form = await findForm(id);
	if (!form) throw new Refusal(404, "There is no such form.");
	return form;
}

async function entryAllowed(
	form: Awaited<ReturnType<typeof formOf>>,
	request: Request,
): Promise<boolean> {
	if (form.entryMode === "open") return true;
	return (
		form.entrySeal !== null &&
		form.entryExpiresAt !== null &&
		form.entryExpiresAt > Date.now() &&
		(await entryMatches(
			form.definition.id,
			form.entryGeneration,
			presentedSecret(request),
			form.entrySeal,
		))
	);
}

/** The definition is read after hydration, with the share capability in a header only. */
export function getEntry(request: Request, formId: string): Promise<Response> {
	return answering(async () => {
		const form = await formOf(formId);
		if (form.state === "draft" || !(await entryAllowed(form, request)))
			throw new Refusal(404, "There is no such form.");
		return json({
			state: form.state,
			definition: form.definition,
			version: form.hash,
			turnstileSiteKey: turnstileSiteKey() ?? null,
		});
	});
}

async function disclosures(definition: Awaited<ReturnType<typeof findPublicVersion>>) {
	if (!definition || definition === "restricted") throw new Refusal(404, "There is no such form.");
	return {
		title: definition.title,
		consent: definition.consent ?? null,
		controller: definition.controller ?? null,
		withdrawal: withdrawalOf(definition),
		keepsApart: detachedQuestions(definition).length > 0,
		embed: definition.embed ?? null,
		feedback: await hasFeedbackConnector(definition.id),
		columns: storedColumns(),
		historyDays: HISTORY_DAYS,
	};
}

export function getEntryDisclosures(request: Request, formId: string): Promise<Response> {
	return answering(async () => {
		const form = await formOf(formId);
		if (form.state === "draft" || !(await entryAllowed(form, request)))
			throw new Refusal(404, "There is no such form.");
		const v = new URL(request.url).searchParams.get("v");
		return json(await disclosures(await findPublicVersion(form, v)));
	});
}

export function getPrivateDisclosures(request: Request, id: string): Promise<Response> {
	return answering(async () => {
		const row = await responseOf(request, id);
		return json({
			...(await disclosures(await definitionOf(createDb(env.DB), row))),
			form: row.formId,
			version: row.definitionHash,
		});
	});
}

async function responseOf(request: Request, id: string): Promise<ResponseRow> {
	const row = await findResponse(createDb(env.DB), id, presentedSecret(request));
	if (!row) throw new Refusal(404, NOT_FOUND);
	return row;
}

/** `POST /api/forms/:form/responses`: starts a response, and returns its id and secret once. */
export function startResponse(request: Request, formId: string): Promise<Response> {
	return answering(async () => {
		const form = await formOf(formId);
		const respondentOrigin = embedOrigins()?.respondent;
		const url = new URL(request.url);
		const respondent = url.origin === respondentOrigin;
		const embedVersion = request.headers.get("X-Embed-Version");
		const contextHeader = request.headers.get("X-Embed-Context");
		const embedHost = respondent ? exactRegisteredHost(form.definition) : undefined;
		if (respondent && (!embedHost || form.entryMode !== "open"))
			throw new Refusal(404, "There is no such form.");
		// A draft does not exist for a respondent yet. A closed form does, and says so.
		if (form.state === "draft" || !(await entryAllowed(form, request)))
			throw new Refusal(404, "There is no such form.");
		if (form.state === "closed") throw new Refusal(403, "This form is closed.");
		const reviewVersion = request.headers.get("X-Form-Version");
		if (form.entryMode === "by-link" ? reviewVersion !== form.hash : reviewVersion !== null)
			throw new Refusal(404, "There is no such form.");
		if (
			respondent &&
			(embedVersion !== form.hash || request.headers.get("Origin") !== respondentOrigin)
		)
			throw new Refusal(400, "Open the form again before starting.");
		let context: ReturnType<typeof acceptedContext>;
		if (contextHeader !== null) {
			if (!respondent || contextHeader.length > 512)
				throw new Refusal(400, "This context is not accepted for this form.");
			let value: unknown;
			try {
				value = JSON.parse(contextHeader);
			} catch {
				throw new Refusal(400, "This context is not accepted for this form.");
			}
			context = acceptedContext(form.definition, value);
			if (!context) throw new Refusal(400, "This context is not accepted for this form.");
		}
		const body = await readBody(request, demoMode() ? demoCreateBody : createBody);
		const startSender = senderKey(request, form.definition.id);
		if (startSender) {
			await withinCeiling(
				env.START_SENDER_LIMIT,
				startSender,
				"Too many starts are coming from this network. Wait a minute and try again.",
				{ limit: "network" },
			);
		}
		await withinCeiling(
			env.START_LIMIT,
			form.definition.id,
			"Many people are starting this form right now. Try again in a minute.",
		);
		if (form.definition.consent && body.consent !== true) {
			throw new Refusal(400, "This form starts once its consent is given.");
		}
		if (demoMode()) {
			if (!env.TURNSTILE_SECRET_KEY || !env.TURNSTILE_SITE_KEY || !env.TURNSTILE_HOSTNAME) {
				throw new Refusal(503, "This form cannot be started right now. Try again later.");
			}
			const turnstile = (body as { turnstile?: string }).turnstile;
			if (!turnstile) {
				throw new Refusal(403, "This form first checks that a person is starting it.");
			}
			const passed = await turnstilePasses(
				env.TURNSTILE_SECRET_KEY,
				turnstile,
				respondent ? url.hostname : env.TURNSTILE_HOSTNAME,
				env,
			);
			if (passed === undefined) {
				throw new Refusal(503, "This form cannot be started right now. Try again later.");
			}
			if (!passed) {
				throw new Refusal(
					403,
					"This form could not check that a person is starting it. Try again.",
				);
			}
		}
		const embed = embedHost ? { origin: embedHost, context } : undefined;
		// A mark that is not one is no mark, as with a save: a page from before them sends none.
		const mark = saveMarkOf(request.headers.get(START_HEADER));
		return json(await createResponse(createDb(env.DB), form, body.device, embed, mark), 201);
	});
}

/** `GET /api/responses/:id`: the answers so far and where the person stopped. */
export function getResponse(request: Request, id: string): Promise<Response> {
	return answering(async () => {
		const row = await responseOf(request, id);
		const db = createDb(env.DB);
		const [form, answers] = await Promise.all([findForm(row.formId), readAnswers(db, row.id)]);
		const formChanged = form?.hash !== row.definitionHash;
		return json({
			form: row.formId,
			answers,
			position: row.position,
			completed: row.completedAt !== null,
			// Whether "take my answers back" would be done if asked now. The page shows the
			// button by it; the request itself is decided again when it comes.
			canWithdraw: mayWithdraw(await definitionOf(db, row), form, row.completedAt !== null),
			// Names the wording the response began under, for a copy of the consent it gave.
			version: row.definitionHash,
			// The form was edited since this response began. The response goes on under the
			// definition it started with, which the page does not have, so it is sent along.
			formChanged,
			definition:
				formChanged || request.headers.get("X-Definition") === "1"
					? await definitionOf(db, row)
					: null,
		});
	});
}

/**
 * `DELETE /api/responses/:id`: withdraws a response, and deletes its answers. The secret is the
 * only thing that can do this, as it is the only thing that can read, and whoever has it can:
 * a second device with the address is the same person as far as the server can tell.
 *
 * A complete response can be taken back while its form is open, when the definition it began
 * under allows that. One whose form has closed gets the answer a wrong secret and a response
 * that is not there get, word for word: the address says nothing about a form's state.
 */
export function deleteResponse(request: Request, id: string): Promise<Response> {
	return answering(async () => {
		const row = await responseOf(request, id);
		const db = createDb(env.DB);
		const outcome = await withdrawResponse(
			db,
			await definitionOf(db, row),
			row,
			await findForm(row.formId),
		);
		if (outcome === "closed") throw new Refusal(404, NOT_FOUND);
		if (outcome === "complete") {
			// What a form that lets go of nothing after the end has always answered.
			throw new Refusal(
				409,
				"This response is complete, so it cannot be withdrawn here. Ask whoever runs the form to delete it.",
			);
		}
		return json({ withdrawn: true });
	});
}

/** `POST /api/responses/:id/progress`: stores an answer as it is given, and the new position. */
export function postProgress(request: Request, id: string): Promise<Response> {
	return answering(async (context) => {
		const row = await responseOf(request, id);
		context.save = { action: "progress", form: row.formId };
		await withinSaveCeiling(row.id);
		const body = await readBody(request, progressBody);
		if (body.answer) {
			const { activeMs } = body.answer;
			body.answer.activeMs = Math.min(Math.max(Math.round(activeMs), 0), MAX_ACTIVE_MS);
		}
		const db = createDb(env.DB);
		// A mark that is not one is no mark, and the save is stored as one without: never refused.
		const save = saveMarkOf(request.headers.get(SAVE_HEADER));
		await saveProgress(db, await definitionOf(db, row), row, { ...body, save });
		return json({ saved: true });
	});
}

/** `POST /api/responses/:id/feedback-preview`: prepares the exact optional copy to preview. */
export function postFeedbackPreview(request: Request, id: string): Promise<Response> {
	return answering(async () => {
		const row = await responseOf(request, id);
		const body = await readBody(request, feedbackPreviewBody);
		const db = createDb(env.DB);
		return json(
			await prepareFeedbackPreview(db, await definitionOf(db, row), row, body.includeNote),
		);
	});
}

/** `POST /api/responses/:id/complete`: marks the response complete. */
export function postComplete(request: Request, id: string): Promise<Response> {
	return answering(async (context) => {
		const row = await responseOf(request, id);
		context.save = { action: "complete", form: row.formId };
		const body = await readCompleteBody(request);
		const db = createDb(env.DB);
		const definition = await definitionOf(db, row);
		const already = await completeResponse(db, definition, row, body.feedbackPreview);
		return json({
			completed: true,
			// Finished before this request: by another tab or device, or by one whose reply was lost.
			...(already ? { already } : {}),
			// For the page that follows, which offers to take the answers back when it may.
			canWithdraw: mayWithdraw(definition, await findForm(row.formId), true),
		});
	});
}

/**
 * `POST /api/forms/:form/detached`: stores the answers a form keeps apart. It takes no response
 * id and no secret, on purpose: nothing in this request says whose answers they go with.
 */
export function postDetached(request: Request, formId: string): Promise<Response> {
	return answering(async () => {
		const form = await formOf(formId);
		// Only a form that takes answers takes these. A draft has no respondents yet, and rows
		// added to a closed one could be told from the rest by when they came. To the sender
		// both are a form there is not.
		if (form.state !== "open") throw new Refusal(404, "There is no such form.");
		const hash = request.headers.get("X-Detached-Version");
		const generationText = request.headers.get("X-Detached-Generation");
		const generation =
			generationText && /^\d{1,10}$/.test(generationText) ? Number(generationText) : null;
		let lease: DetachedAuthority | undefined;
		if (form.entryMode === "by-link") {
			if (
				hash !== form.hash ||
				generation !== form.entryGeneration ||
				form.entrySeal === null ||
				form.entryExpiresAt === null ||
				form.entryExpiresAt <= Date.now()
			)
				throw new Refusal(404, "There is no such form.");
			const row = await createDb(env.DB)
				.select()
				.from(detachedCapability)
				.where(
					and(
						eq(detachedCapability.formId, formId),
						eq(detachedCapability.definitionHash, hash),
						eq(detachedCapability.generation, generation),
					),
				)
				.get();
			if (
				!row ||
				!(await detachedMatches(formId, hash, generation, presentedSecret(request), row.seal))
			)
				throw new Refusal(404, "There is no such form.");
			lease = {
				hash,
				generation,
				seal: row.seal,
				entrySeal: form.entrySeal,
				entryExpiresAt: form.entryExpiresAt,
			};
		} else if (generationText !== null || (hash !== null && hash !== form.hash)) {
			throw new Refusal(404, "There is no such form.");
		}
		const body = await readBody(request, detachedBody);
		const detachedSender = senderKey(request, form.definition.id);
		if (detachedSender) {
			await withinCeiling(
				env.DETACHED_SENDER_LIMIT,
				detachedSender,
				"Too many sends are coming from this network. Wait a minute and try again.",
				{ limit: "network" },
			);
		}
		await withinCeiling(
			env.DETACHED_LIMIT,
			form.definition.id,
			"Many people are sending this right now. Try again in a minute.",
		);
		await saveDetached(
			createDb(env.DB),
			form,
			body.answers,
			detachedSaveMarkOf(request.headers.get(DETACHED_SAVE_HEADER)),
			lease,
		);
		return json({ stored: true }, 201);
	});
}
