import {
	type Definition,
	getAnswer,
	placesOf,
	type ResponseAnswers,
	reachedAnswers,
} from "@gateweave/forms-schema";
import { and, eq } from "drizzle-orm";
import * as v from "valibot";
import { readAnswers } from "./answer-store";
import { type Database, runBatch } from "./db";
import { feedbackConnector, feedbackPreview, response } from "./db/schema";
import { Refusal } from "./refusal";
import type { ResponseRow } from "./responses";
import { randomToken } from "./secret";
import { type CompletionCopy, feedbackPreviewStatement } from "./statements";

const boundedContext = v.pipe(v.string(), v.trim(), v.minCodePoints(1), v.maxCodePoints(80));
const contextSchema = v.strictObject({
	product: v.optional(boundedContext),
	version: v.optional(boundedContext),
	route: v.optional(
		v.pipe(
			v.string(),
			v.trim(),
			v.minCodePoints(1),
			v.maxCodePoints(80),
			v.regex(/^(?:[A-Za-z0-9._-]+|\/[A-Za-z0-9/_~.-]*)$/),
		),
	),
	plan: v.optional(boundedContext),
});

export interface FeedbackProjection {
	choice?: string;
	rating?: number;
	note?: string;
	product?: string;
	version?: string;
	route?: string;
	plan?: string;
}

type ConnectorRow = typeof feedbackConnector.$inferSelect;

const unavailable = () => new Refusal(409, "This feedback copy is not available.");

/** Track stores user text only when SQLite can return it unchanged. */
function wellFormed(text: string): boolean {
	return !text.includes("\0") && text.isWellFormed();
}
const stale = () =>
	new Refusal(409, "This feedback preview is no longer current.", { feedback: "stale" });

function approvedContext(row: ConnectorRow): FeedbackProjection {
	let raw: unknown;
	try {
		raw = JSON.parse(row.contextJson);
	} catch {
		throw unavailable();
	}
	const parsed = v.safeParse(contextSchema, raw);
	if (!parsed.success) throw unavailable();
	const context: FeedbackProjection = {};
	for (const key of ["product", "version", "route", "plan"] as const) {
		const value = parsed.output[key];
		if (value !== undefined && !wellFormed(value)) throw unavailable();
		if (value !== undefined) context[key] = value;
	}
	return context;
}

function projectionOf(
	definition: Definition,
	answers: ResponseAnswers,
	connector: ConnectorRow,
	includeNote: boolean,
): FeedbackProjection {
	const reached = reachedAnswers(definition, answers).answers;
	const places = placesOf(definition);
	if (connector.measureKind !== "choice" && connector.measureKind !== "rating") throw unavailable();
	const measurePlace = places.questions.get(connector.measureQuestionId);
	if (!measurePlace || measurePlace.question.detached) throw unavailable();
	const measure = getAnswer(reached, connector.measureQuestionId)?.value;
	if (measure === undefined || measure === null) {
		throw new Refusal(422, "The feedback question has no answer yet.", { feedback: "missing" });
	}

	const projection: FeedbackProjection = {};
	if (connector.measureKind === "choice") {
		if (
			measurePlace.question.type !== "single_choice" &&
			measurePlace.question.type !== "dropdown"
		) {
			throw unavailable();
		}
		if (
			typeof measure !== "object" ||
			!("option" in measure) ||
			typeof measure.option !== "string" ||
			measure.option.length === 0 ||
			measure.option.length > 200
		) {
			throw unavailable();
		}
		if (!wellFormed(measure.option)) throw unavailable();
		projection.choice = measure.option;
	} else {
		if (measurePlace.question.type !== "number") throw unavailable();
		if (typeof measure !== "number" || !Number.isInteger(measure) || measure < 1 || measure > 5) {
			throw unavailable();
		}
		projection.rating = measure;
	}

	if (includeNote) {
		if (!connector.noteQuestionId) {
			throw new Refusal(400, "This feedback copy has no note to include.");
		}
		const notePlace = places.questions.get(connector.noteQuestionId);
		if (
			!notePlace ||
			notePlace.question.detached ||
			(notePlace.question.type !== "long_text" && notePlace.question.type !== "short_text")
		) {
			throw unavailable();
		}
		const note = getAnswer(reached, connector.noteQuestionId)?.value;
		if (note !== undefined && note !== null) {
			if (typeof note !== "string") throw unavailable();
			if (note.length > 2_000) {
				throw new Refusal(422, "The note is too long for this feedback copy.", {
					feedback: "note-too-long",
				});
			}
			if (!wellFormed(note)) {
				throw new Refusal(422, "The note cannot be carried by this feedback copy.", {
					feedback: "note-malformed",
				});
			}
			if (note.length > 0) projection.note = note;
		}
	}
	return { ...projection, ...approvedContext(connector) };
}

/** Parses the server's frozen projection back only when it is still exactly that shape. */
function storedProjection(text: string): FeedbackProjection {
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		throw unavailable();
	}
	if (typeof value !== "object" || value === null || Array.isArray(value)) throw unavailable();
	const projection = value as Record<string, unknown>;
	const allowed = new Set(["choice", "rating", "note", "product", "version", "route", "plan"]);
	if (Object.keys(projection).some((key) => !allowed.has(key))) throw unavailable();
	const textValue = (
		key: "choice" | "note" | "product" | "version" | "route" | "plan",
		max: number,
	) => {
		const item = projection[key];
		if (item === undefined) return;
		if (typeof item !== "string" || item.length === 0 || item.length > max || !wellFormed(item)) {
			throw unavailable();
		}
	};
	textValue("choice", 200);
	textValue("note", 2_000);
	for (const key of ["product", "version", "plan"] as const) {
		const item = projection[key];
		if (item !== undefined && (typeof item !== "string" || item.trim() !== item))
			throw unavailable();
	}
	textValue("product", 80);
	textValue("version", 80);
	textValue("route", 80);
	textValue("plan", 80);
	if (
		projection.route !== undefined &&
		(typeof projection.route !== "string" ||
			!/^(?:[A-Za-z0-9._-]+|\/[A-Za-z0-9/_~.-]*)$/.test(projection.route))
	) {
		throw unavailable();
	}
	if (
		projection.rating !== undefined &&
		(typeof projection.rating !== "number" ||
			!Number.isInteger(projection.rating) ||
			projection.rating < 1 ||
			projection.rating > 5)
	) {
		throw unavailable();
	}
	if (
		(projection.choice === undefined && projection.rating === undefined) ||
		(projection.choice !== undefined && projection.rating !== undefined)
	) {
		throw unavailable();
	}
	return projection as FeedbackProjection;
}

async function revisionOf(db: Database, row: ResponseRow) {
	return db
		.select({ answerRevision: response.answerRevision, completedAt: response.completedAt })
		.from(response)
		.where(and(eq(response.id, row.id), eq(response.secretSeal, row.secretSeal)))
		.get();
}

/** Prepares and stores the exact copy a page can show before the person chooses it. */
export async function prepareFeedbackPreview(
	db: Database,
	definition: Definition,
	row: ResponseRow,
	includeNote: boolean,
): Promise<{
	preview: string;
	destination: string;
	audience: string;
	includeNote: boolean;
	projection: FeedbackProjection;
}> {
	if (row.completedAt !== null) throw new Refusal(409, "This response is complete.");
	const connector = await db
		.select()
		.from(feedbackConnector)
		.where(eq(feedbackConnector.formId, row.formId))
		.get();
	if (!connector) throw new Refusal(404, "There is no feedback copy to preview.");

	for (let attempt = 0; attempt < 3; attempt++) {
		const before = await revisionOf(db, row);
		if (!before) throw new Refusal(404, "There is no such response.");
		if (before.completedAt !== null) throw new Refusal(409, "This response is complete.");
		const answers = await readAnswers(db, row.id);
		const after = await revisionOf(db, row);
		if (!after) throw new Refusal(404, "There is no such response.");
		if (after.completedAt !== null) throw new Refusal(409, "This response is complete.");
		if (before.answerRevision !== after.answerRevision) continue;
		const projection = projectionOf(definition, answers, connector, includeNote);
		const preview = {
			id: randomToken(12),
			responseId: row.id,
			formId: row.formId,
			connectorId: connector.id,
			connectorVersion: connector.version,
			connectorGeneration: connector.generation,
			grantReference: connector.grantReference,
			approvedOrigin: connector.approvedOrigin,
			definitionHash: row.definitionHash,
			answerRevision: after.answerRevision,
			includeNote,
			projection: JSON.stringify(projection),
			now: Date.now(),
		};
		const written = await runBatch(db, feedbackPreviewStatement(preview));
		if (written.at(-1) === 1) {
			return {
				preview: preview.id,
				destination: connector.destination,
				audience: connector.audience,
				includeNote,
				projection,
			};
		}
	}
	throw new Refusal(409, "This response changed while the copy was prepared.", {
		feedback: "stale",
	});
}

/** Reads the exact copy completion was given, or refuses it as stale before any write. */
export async function completionCopy(
	db: Database,
	row: ResponseRow,
	answerRevision: number,
	previewId: string,
	now: number,
): Promise<CompletionCopy> {
	const found = await db
		.select({
			preview: feedbackPreview,
			connector: feedbackConnector,
		})
		.from(feedbackPreview)
		.innerJoin(feedbackConnector, eq(feedbackConnector.id, feedbackPreview.connectorId))
		.where(and(eq(feedbackPreview.id, previewId), eq(feedbackPreview.responseId, row.id)))
		.get();
	if (
		!found ||
		found.connector.formId !== row.formId ||
		found.preview.definitionHash !== row.definitionHash ||
		found.preview.answerRevision !== answerRevision ||
		found.preview.connectorVersion !== found.connector.version ||
		found.preview.connectorGeneration !== found.connector.generation ||
		found.preview.grantReference !== found.connector.grantReference ||
		found.preview.approvedOrigin !== found.connector.approvedOrigin
	) {
		throw stale();
	}
	if (
		found.connector.generation.length === 0 ||
		found.connector.generation.length > 64 ||
		!wellFormed(found.connector.generation)
	) {
		throw unavailable();
	}
	const projection = storedProjection(found.preview.projectionJson);
	const deliveryId = randomToken(16);
	const sentAt = now;
	// Server-owned envelope fields go last, so even a damaged stored projection cannot replace them.
	const payload = {
		...projection,
		kind: "feedback",
		generation: found.connector.generation,
		deliveryId,
		sentAt: new Date(sentAt).toISOString(),
	};
	return {
		previewId,
		definitionHash: row.definitionHash,
		formId: row.formId,
		outboxId: randomToken(12),
		connectorId: found.connector.id,
		generation: found.connector.generation,
		projection: found.preview.projectionJson,
		deliveryId,
		sentAt,
		payload: JSON.stringify(payload),
	};
}

/** Whether the preview still passes the same checks the completion batch asks again. */
export async function feedbackPreviewCurrent(
	db: Database,
	row: ResponseRow,
	answerRevision: number,
	copy: CompletionCopy,
): Promise<boolean> {
	const found = await db
		.select({
			projection: feedbackPreview.projectionJson,
			connectorId: feedbackPreview.connectorId,
			generation: feedbackConnector.generation,
			previewGeneration: feedbackPreview.connectorGeneration,
			previewReference: feedbackPreview.grantReference,
			previewOrigin: feedbackPreview.approvedOrigin,
			connectorReference: feedbackConnector.grantReference,
			connectorOrigin: feedbackConnector.approvedOrigin,
		})
		.from(feedbackPreview)
		.innerJoin(feedbackConnector, eq(feedbackConnector.id, feedbackPreview.connectorId))
		.where(
			and(
				eq(feedbackPreview.id, copy.previewId),
				eq(feedbackPreview.responseId, row.id),
				eq(feedbackPreview.definitionHash, row.definitionHash),
				eq(feedbackPreview.answerRevision, answerRevision),
				eq(feedbackConnector.formId, row.formId),
				eq(feedbackConnector.version, feedbackPreview.connectorVersion),
			),
		)
		.get();
	return (
		found !== undefined &&
		found.projection === copy.projection &&
		found.connectorId === copy.connectorId &&
		found.generation === copy.generation &&
		found.previewGeneration === copy.generation &&
		found.previewReference === found.connectorReference &&
		found.previewOrigin === found.connectorOrigin
	);
}

export { stale as feedbackStale };
