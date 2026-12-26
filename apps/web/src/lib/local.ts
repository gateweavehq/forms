import {
	anyAnswerValueSchema,
	getAnswer,
	type ResponseAnswers,
	withAnswer,
} from "@gateweave/forms-schema";
import * as v from "valibot";
import type { Progress } from "./client";

/**
 * What this browser remembers, in its own storage. All of it is a convenience: the server holds
 * the answers, and the address holds the way back to them. Storage can be full, switched off or
 * cleared, so nothing here may fail loudly.
 */

const filled = v.pipe(v.string(), v.minCodePoints(1));
const savedSchema = v.object({ id: filled, secret: filled });

export type SavedResponse = v.InferOutput<typeof savedSchema>;

function read(key: string): string | undefined {
	try {
		return window.localStorage.getItem(key) ?? undefined;
	} catch {
		return undefined;
	}
}

function write(key: string, value: string | undefined): void {
	try {
		if (value === undefined) window.localStorage.removeItem(key);
		else window.localStorage.setItem(key, value);
	} catch {
		// Private windows and full disks: the form works without this.
	}
}

const responseKey = (formId: string) => `forms:response:${formId}`;

/** The response this browser started on a form, so that the form's bare link can offer it again. */
export function rememberedResponse(formId: string): SavedResponse | undefined {
	const text = read(responseKey(formId));
	if (!text) return undefined;
	try {
		const parsed = v.safeParse(savedSchema, JSON.parse(text));
		return parsed.success ? parsed.output : undefined;
	} catch {
		return undefined;
	}
}

export function rememberResponse(formId: string, saved: SavedResponse): void {
	write(responseKey(formId), JSON.stringify(saved));
}

export function forgetResponse(formId: string): void {
	write(responseKey(formId), undefined);
}

const unsentKey = (responseId: string) => `forms:unsent:${responseId}`;

const unsentSchema = v.array(
	v.object({
		answer: v.optional(
			v.object({
				question: filled,
				item: v.optional(filled),
				value: v.nullable(anyAnswerValueSchema),
				activeMs: v.pipe(v.number(), v.safeInteger(), v.minValue(0)),
			}),
		),
		position: v.optional(filled),
		save: v.optional(filled),
	}),
);

/**
 * What a response's page had not yet sent when it went away. Unreadable or missing storage reads
 * as nothing: the server checks every answer again when it arrives.
 */
export function unsentProgress(responseId: string): Progress[] {
	const text = read(unsentKey(responseId));
	if (!text) return [];
	try {
		const parsed = v.safeParse(unsentSchema, JSON.parse(text));
		return parsed.success ? parsed.output : [];
	} catch {
		return [];
	}
}

/** Keeps what is waiting to be sent, or forgets it once nothing is. */
export function keepUnsent(responseId: string, waiting: readonly Progress[]): void {
	write(unsentKey(responseId), waiting.length === 0 ? undefined : JSON.stringify(waiting));
}

const AUTO_ADVANCE = "forms:auto-advance";

/** Whether a card moves on by itself after an answer. On until the person turns it off. */
export function autoAdvancePreferred(): boolean {
	return read(AUTO_ADVANCE) !== "off";
}

export function preferAutoAdvance(on: boolean): void {
	write(AUTO_ADVANCE, on ? undefined : "off");
}

/** The address that opens a response: its page, with the secret after the `#`. */
export function responseAddress(formId: string, saved: SavedResponse): string {
	return `/f/${encodeURIComponent(formId)}/r/${encodeURIComponent(saved.id)}#${saved.secret}`;
}

/** The answers the server sent, with what this browser still has to send laid over them. */
export function withUnsent(answers: ResponseAnswers, unsent: readonly Progress[]): ResponseAnswers {
	let next = answers;
	for (const { answer } of unsent) {
		if (!answer) continue;
		const before = getAnswer(next, answer.question, answer.item);
		next = withAnswer(next, answer.question, answer.item, {
			value: answer.value,
			activeMs: (before?.activeMs ?? 0) + answer.activeMs,
			changes: before?.changes ?? 0,
		});
	}
	return next;
}
