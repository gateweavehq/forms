import { detachedQuestions, withdrawalOf } from "@gateweave/forms-schema";
import { createServerFn } from "@tanstack/react-start";
import * as v from "valibot";

/**
 * A form as its link shows it, or null when there is no such form. An open or closed form's
 * definition is public: it is what the page shows to anyone with the link. A draft's is not
 * yet, so none comes back. No session is read here: this is the respondent's side.
 */
const formAndVersion = v.object({
	form: v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(64)),
	v: v.optional(v.pipe(v.string(), v.maxCodePoints(64))),
});

export const getForm = createServerFn({ method: "GET" })
	.validator(v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(64)))
	.handler(async ({ data: id }) => {
		const { findForm } = await import("#/server/forms");
		const { turnstileSiteKey } = await import("#/server/demo");
		const { embedOrigins } = await import("#/server/embed");
		const form = await findForm(id);
		if (!form) return null;
		const origins = embedOrigins() ?? null;
		if (form.state === "draft")
			return { state: form.state, definition: null, turnstileSiteKey: null, origins };
		if (form.entryMode === "by-link")
			return { state: "restricted" as const, definition: null, turnstileSiteKey: null, origins };
		return {
			state: form.state,
			definition: form.definition,
			version: form.hash,
			origins,
			turnstileSiteKey: turnstileSiteKey() ?? null,
		};
	});

/**
 * A form's consent text, for a copy to print or keep: the current one, or the one the form had
 * under a hash, which is what a response that began earlier agreed to. Null when there is no
 * such form; a draft has none to show yet.
 */
export const getConsent = createServerFn({ method: "GET" })
	.validator(formAndVersion)
	.handler(async ({ data }) => {
		const { findForm, findPublicVersion } = await import("#/server/forms");
		const form = await findForm(data.form);
		if (!form || form.state === "draft") return null;
		if (form.entryMode === "by-link" && (!data.v || data.v === form.hash))
			return "restricted" as const;
		const definition = await findPublicVersion(form, data.v);
		if (!definition || definition === "restricted") return definition ?? null;
		return {
			title: definition.title,
			consent: definition.consent ?? null,
			controller: definition.controller ?? null,
			withdrawal: withdrawalOf(definition),
		};
	});

/**
 * What the server stores when someone answers this form, for the page that tells them: the
 * columns of the tables their answers go into, read from the schema itself, with who runs the
 * form and until when answers can be taken back. `v` names the wording a response began under,
 * as for the consent. Null when there is no such form; a draft has no respondents yet.
 */
export const getStored = createServerFn({ method: "GET" })
	.validator(formAndVersion)
	.handler(async ({ data }) => {
		const { findForm, findPublicVersion, hasFeedbackConnector } = await import("#/server/forms");
		const { HISTORY_DAYS, storedColumns } = await import("#/server/stored");
		const form = await findForm(data.form);
		if (!form || form.state === "draft") return null;
		if (form.entryMode === "by-link" && (!data.v || data.v === form.hash))
			return "restricted" as const;
		const definition = await findPublicVersion(form, data.v);
		if (!definition || definition === "restricted") return definition ?? null;
		return {
			title: definition.title,
			controller: definition.controller ?? null,
			withdrawal: withdrawalOf(definition),
			keepsApart: detachedQuestions(definition).length > 0,
			embed: definition.embed ?? null,
			feedback: await hasFeedbackConnector(definition.id),
			columns: storedColumns(),
			historyDays: HISTORY_DAYS,
		};
	});
