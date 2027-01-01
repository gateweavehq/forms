import { createServerFn } from "@tanstack/react-start";
import * as v from "valibot";

/**
 * What the results pages load. Each asks the server whether the form belongs to whoever is
 * signed in before it reads a response; a form that is missing, someone else's, or asked for by
 * nobody signed in comes back as `null`, which the pages show as "not found".
 */

const formId = v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(64));

/** A part of the address that is dropped, not refused, when it is not what it should be. */
export const optionalOrDropped = <T extends v.GenericSchema>(schema: T) =>
	v.fallback(v.optional(schema), undefined);
const upTo = (n: number) => optionalOrDropped(v.pipe(v.string(), v.maxCodePoints(n)));

/** Which results: a version of the form, and the responses to count. As the address carries them. */
const searchEntries = {
	v: upTo(64),
	device: optionalOrDropped(v.picklist(["phone", "tablet", "desk"])),
	q: upTo(64),
	o: upTo(64),
	cursor: upTo(128),
};
export const resultsSearch = v.object(searchEntries);

export type ResultsSearch = v.InferOutput<typeof resultsSearch>;

const resultsQuery = v.object({
	...searchEntries,
	form: formId,
	view: v.picklist(["overview", "questions", "items", "responses"]),
});

export const getResults = createServerFn({ method: "GET" })
	.validator(resultsQuery)
	.handler(async ({ data }) => {
		const { currentUser, db } = await import("#/server/auth");
		const { NotFound, ownedForm } = await import("#/server/owner");
		const { countResponses, loadCountedResponsePage, loadRecords, medianActiveMs, versionOf } =
			await import("#/server/results");
		const results = await import("@gateweave/forms-results");
		try {
			const row = await ownedForm(db, await currentUser(), data.form);
			const { hash, definition } = await versionOf(db, row, data.v);
			const filterQuestions = results.filterQuestions(definition);
			const choice =
				data.q !== undefined && data.o !== undefined
					? filterQuestions.find(({ id }) => id === data.q)
					: undefined;
			const filter = {
				device: data.device,
				question: choice?.id,
				option: choice ? data.o : undefined,
			};
			const filters = filterQuestions.map((question) => ({
				id: question.id,
				label: question.label,
				options:
					"options" in question ? question.options.map(({ id, label }) => ({ id, label })) : [],
			}));
			if (data.view === "responses") {
				const counting = countResponses(db, row, hash);
				// With nothing filtered the page's count is the same count: the promise is shared.
				const bare = filter.device === undefined && filter.question === undefined;
				const [page, timing, allCount] = await Promise.all([
					loadCountedResponsePage(
						db,
						row,
						hash,
						filter,
						data.cursor,
						definition,
						bare ? counting : undefined,
					),
					medianActiveMs(db, row, hash, definition),
					counting,
				]);
				const medianMs = timing.value;
				const frame = {
					version: hash,
					/** Responses to this version, and how many of them the filter keeps. */
					all: allCount,
					counted: page.counted,
					filters,
				};
				// `signals` still reads each listed response through the flow, so an escaped answer is
				// left out. Its own median is only the page's, though: fast is measured against the
				// version-wide median queried above.
				const pageSignals = new Map(
					results.signals(definition, page.records).responses.map((entry) => [entry.id, entry]),
				);
				return {
					view: data.view,
					frame,
					medianMs,
					medianPending: timing.pending,
					nextCursor: page.nextCursor,
					responses: page.records.map((record) => {
						const found = pageSignals.get(record.id);
						const activeMs = found?.activeMs ?? 0;
						return {
							id: record.id,
							device: record.device,
							createdAt: record.createdAt,
							completedAt: record.completedAt,
							signals: {
								id: record.id,
								activeMs,
								fast:
									record.completedAt !== null &&
									medianMs !== null &&
									activeMs < medianMs * results.FAST_SHARE,
								straight: found?.straight ?? [],
								changes: found?.changes ?? 0,
							},
						};
					}),
				};
			}
			const all = await loadRecords(db, row, hash);
			const counted = results.applyFilter(definition, all, filter);
			const frame = {
				version: hash,
				/** Responses to this version, and how many of them the filter keeps. */
				all: all.length,
				counted: counted.length,
				filters,
			};
			if (data.view === "overview") {
				return { view: data.view, frame, overview: results.overview(definition, counted) };
			}
			if (data.view === "questions") {
				return {
					view: data.view,
					frame,
					sections: results.questionSummaries(definition, counted),
				};
			}
			if (data.view === "items") {
				return { view: data.view, frame, tables: results.repeatTables(definition, counted) };
			}
		} catch (error) {
			if (error instanceof NotFound) return null;
			throw error;
		}
	});

type Results = NonNullable<Awaited<ReturnType<typeof getResults>>>;
export type ResultsFrame = Results["frame"];
export type ResultsOf<View extends Results["view"]> = Extract<Results, { view: View }>;

/** One response of one of the signed-in person's forms, question by question. */
export const getResponse = createServerFn({ method: "GET" })
	.validator(v.object({ form: formId, response: formId }))
	.handler(async ({ data }) => {
		const { currentUser, db } = await import("#/server/auth");
		const { NotFound, ownedForm } = await import("#/server/owner");
		const { loadRecord } = await import("#/server/results");
		const { activeMsOf, responseLines } = await import("@gateweave/forms-results");
		try {
			const row = await ownedForm(db, await currentUser(), data.form);
			const found = await loadRecord(db, row, data.response);
			if (!found) return null;
			const { record, definition, hash } = found;
			return {
				id: record.id,
				device: record.device,
				createdAt: record.createdAt,
				completedAt: record.completedAt,
				activeMs: activeMsOf(record),
				version: hash,
				sections: responseLines(definition, record),
			};
		} catch (error) {
			if (error instanceof NotFound) return null;
			throw error;
		}
	});

/**
 * The answers one of the signed-in person's forms keeps apart, once it is closed and holds
 * enough of them, in an order drawn anew each time. Before that, only why they are not shown.
 */
export const getDetached = createServerFn({ method: "GET" })
	.validator(formId)
	.handler(async ({ data: id }) => {
		const { currentUser, db } = await import("#/server/auth");
		const { NotFound, ownedForm } = await import("#/server/owner");
		const { loadDetached } = await import("#/server/results");
		const { inWords } = await import("@gateweave/forms-results");
		const { isAnswered, ownEntry } = await import("@gateweave/forms-schema");
		try {
			const row = await ownedForm(db, await currentUser(), id);
			const detached = await loadDetached(db, row);
			if (detached.state !== "shown") return detached;
			const { questions, rows } = detached;
			return {
				state: detached.state,
				questions: questions.map(({ id: questionId, label }) => ({ id: questionId, label })),
				rows: rows.map((answers) =>
					questions.map((question) => {
						const value = ownEntry(answers, question.id) as
							| Parameters<typeof inWords>[1]
							| undefined;
						return isAnswered(value) ? inWords(question, value) : "";
					}),
				),
			};
		} catch (error) {
			if (error instanceof NotFound) return null;
			throw error;
		}
	});
