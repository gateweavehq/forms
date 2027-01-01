import { createServerFn } from "@tanstack/react-start";
import * as v from "valibot";

/**
 * What the pages of someone who runs forms load. Each asks the server who is signed in and, for
 * a form, whether it is theirs; a form that is missing, someone else's, or asked for by nobody
 * signed in comes back as `null`, and the page shows "not found" for all three.
 */

/** The signed-in person's forms, or null when nobody is signed in. */
export const getMyForms = createServerFn({ method: "GET" }).handler(async () => {
	const { currentUser, db } = await import("#/server/auth");
	const { listForms } = await import("#/server/owner");
	const { examples } = await import("#/server/forms");
	const user = await currentUser();
	if (!user) return null;
	const forms = await listForms(db, user);
	const mine = new Set(forms.map((form) => form.id));
	return {
		user,
		forms,
		/** Example forms this deployment serves that are not in this account yet. */
		examples: examples().filter((example) => !mine.has(example.id)).length,
	};
});

/** One of the signed-in person's forms, with its versions. */
export const getOwnedForm = createServerFn({ method: "GET" })
	.validator(v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(64)))
	.handler(async ({ data: id }) => {
		const { currentUser, db } = await import("#/server/auth");
		const { canEnablePrivateEntry } = await import("#/server/forms");
		const { definitionOfVersion, NotFound, ownedForm, versions } = await import("#/server/owner");
		const { withdrawalOf } = await import("@gateweave/forms-schema");
		try {
			const row = await ownedForm(db, await currentUser(), id);
			const [current, all] = await Promise.all([
				definitionOfVersion(db, row, row.definitionHash),
				versions(db, row),
			]);
			return {
				id: row.id,
				title: row.title,
				state: row.state,
				entryMode: row.entryMode,
				/** What a page names when it changes entry or the definition. */
				entryGeneration: row.entryGeneration,
				definitionHash: row.definitionHash,
				privateEntryEnabled: canEnablePrivateEntry(),
				entryExpiresAt: row.entryExpiresAt,
				entryActive:
					row.entrySeal !== null && row.entryExpiresAt !== null && row.entryExpiresAt > Date.now(),
				/** Who runs it, as its first page says, or null: then it cannot be opened yet. */
				controller: current?.controller ?? null,
				withdrawal: withdrawalOf(current ?? {}),
				versions: all,
			};
		} catch (error) {
			if (error instanceof NotFound) return null;
			throw error;
		}
	});

export type OwnedForm = NonNullable<Awaited<ReturnType<typeof getOwnedForm>>>;

/**
 * How much one of the signed-in person's forms holds, for the settings page that asks before
 * deleting. It counts every answer of the form, so no other page asks.
 */
export const getFormHoldings = createServerFn({ method: "GET" })
	.validator(v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(64)))
	.handler(async ({ data: id }) => {
		const { currentUser, db } = await import("#/server/auth");
		const { holdings, NotFound, ownedForm } = await import("#/server/owner");
		try {
			return await holdings(db, await ownedForm(db, await currentUser(), id));
		} catch (error) {
			if (error instanceof NotFound) return null;
			throw error;
		}
	});

/** The machine keys that work for one of the signed-in person's forms, newest first. */
export const getFormKeys = createServerFn({ method: "GET" })
	.validator(v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(64)))
	.handler(async ({ data: id }) => {
		const { currentUser, db } = await import("#/server/auth");
		const { listMachineKeys } = await import("#/server/machine");
		const { NotFound, ownedForm } = await import("#/server/owner");
		try {
			const row = await ownedForm(db, await currentUser(), id);
			const keys = await listMachineKeys(db, row);
			return keys
				.filter((key) => key.revokedAt === null)
				.map(({ id, prefix, createdAt }) => ({ id, prefix, createdAt }));
		} catch (error) {
			if (error instanceof NotFound) return null;
			throw error;
		}
	});

/** For the first page: whether someone is signed in, and the examples this server serves. */
export const getHome = createServerFn({ method: "GET" }).handler(async () => {
	const { currentUser } = await import("#/server/auth");
	const { examples } = await import("#/server/forms");
	return {
		signedIn: (await currentUser()) !== null,
		examples: examples().map(({ id, title }) => ({ id, title })),
	};
});
