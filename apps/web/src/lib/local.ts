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

/**
 * Forgets one response, and only that one: a second tab may have started another since, and
 * that one is what this browser now remembers.
 */
export function forgetResponse(formId: string, responseId: string): void {
	if (rememberedResponse(formId)?.id === responseId) write(responseKey(formId), undefined);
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
		replaced: v.optional(v.nullable(anyAnswerValueSchema)),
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

function writeUnsent(responseId: string, entries: readonly Progress[]): void {
	write(unsentKey(responseId), entries.length === 0 ? undefined : JSON.stringify(entries));
}

/**
 * Keeps what this page is waiting to send. Two tabs can be open on one response, so what another
 * tab left here stays: only this page's own saves are replaced, and `done`, the one that has
 * just arrived or was refused, is removed. With nothing waiting and nothing done, everything goes:
 * the response takes nothing more.
 */
export function keepUnsent(
	responseId: string,
	waiting: readonly Progress[],
	done?: Progress,
): void {
	if (!done && waiting.length === 0) {
		writeUnsent(responseId, []);
		return;
	}
	const own = new Set([done?.save, ...waiting.map((progress) => progress.save)]);
	const others = unsentProgress(responseId).filter(
		(progress) => progress.save !== undefined && !own.has(progress.save),
	);
	writeUnsent(responseId, [...others, ...waiting]);
}

/** Removes these saves, which will not be sent. */
export function dropUnsent(responseId: string, dropped: readonly Progress[]): void {
	const marks = new Set(dropped.map((progress) => progress.save));
	writeUnsent(
		responseId,
		unsentProgress(responseId).filter((progress) => !marks.has(progress.save)),
	);
}

/** One answer as text that does not depend on the order of keys or of chosen options. */
function comparable(value: unknown): string {
	return JSON.stringify(value ?? null, (key, inner: unknown) => {
		if (typeof inner === "string") return inner.trim();
		if (Array.isArray(inner)) return key === "options" ? [...inner].sort() : inner;
		if (typeof inner !== "object" || inner === null) return inner;
		return Object.fromEntries(Object.entries(inner).sort(([a], [b]) => (a < b ? -1 : 1)));
	});
}

export function sameValue(a: unknown, b: unknown): boolean {
	return comparable(a) === comparable(b);
}

/**
 * Splits what was left unsent into what still goes and what a newer answer has overtaken: the
 * server holds neither what the save was made over nor what it would write, so it was answered
 * again since, on another device. A save kept before pages noted `replaced` goes as it always did.
 */
export function stillCurrent(
	answers: ResponseAnswers,
	unsent: readonly Progress[],
): { current: Progress[]; overtaken: Progress[] } {
	const current: Progress[] = [];
	const overtaken: Progress[] = [];
	// What the server will hold once the saves before this one have arrived.
	const held = new Map<string, unknown>();
	for (const progress of unsent) {
		const { answer, replaced } = progress;
		if (!answer) {
			current.push(progress);
			continue;
		}
		const key = JSON.stringify([answer.question, answer.item ?? null]);
		const stored = held.has(key)
			? held.get(key)
			: getAnswer(answers, answer.question, answer.item)?.value;
		if (
			replaced !== undefined &&
			!sameValue(stored, replaced) &&
			!sameValue(stored, answer.value)
		) {
			overtaken.push(progress);
			continue;
		}
		held.set(key, answer.value);
		current.push(progress);
	}
	return { current, overtaken };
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
