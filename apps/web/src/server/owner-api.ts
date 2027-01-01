import { env } from "cloudflare:workers";
import {
	codebookCsv,
	detachedCsv,
	type ResponseRecord,
	responsesCsvParts,
} from "@gateweave/forms-results";
import { controllerSchema } from "@gateweave/forms-schema";
import { APIError } from "better-auth/api";
import * as v from "valibot";
import { OWNER_BODY_MAX } from "#/lib/limits";
import { type CurrentUser, currentUser, db, getAuth } from "./auth";
import { TOO_MANY_TRIES } from "./auth/config";
import { readCapped, TooLarge } from "./body";
import { runBatch } from "./db";
import { canEnablePrivateEntry } from "./forms";
import { issueMachineKey, listMachineKeys, revokeMachineKey } from "./machine";
import { machineOrigin } from "./machine-api";
import {
	addExamples,
	createForm,
	deleteAccount,
	deleteAllResponses,
	deleteForm,
	deleteResponse,
	NotFound,
	ownedForm,
	preview,
	Refused,
	replaceDefinition,
	setController,
	setState,
} from "./owner";
import { DETACHED_MIN, loadDetached, recordPages, versionOf } from "./results";
import { randomToken, sealDetached, sealEntry } from "./secret";
import { entryStatements } from "./statements";

const previewBody = v.strictObject({
	kind: v.picklist(["definition", "tally"]),
	text: v.string(),
	acceptDifferences: v.optional(v.boolean()),
	detachEmail: v.optional(v.boolean()),
	id: v.optional(v.pipe(v.string(), v.maxCodePoints(64))),
});
const definitionBody = v.strictObject({
	definition: v.unknown(),
	/** The definition the page was opened on, by its hash. */
	shown: v.optional(v.string()),
});
// Not "draft": a form that was opened has been seen by people, and may have their answers.
// Going back to a draft would make its link say it is not open yet, which would not be true.
const stateBody = v.strictObject({ state: v.picklist(["open", "closed"]) });
const entryBody = v.strictObject({
	action: v.picklist(["open", "issue", "revoke"]),
	/** The entry the page showed, as its number. */
	generation: v.optional(v.number()),
});
/** What the person typed to say that they mean it: the form's id. */
/** How many responses the page showed before asking to delete them. */
const shownCount = v.optional(v.pipe(v.number(), v.safeInteger(), v.minValue(0)));
const confirmBody = v.strictObject({
	confirm: v.pipe(v.string(), v.maxCodePoints(320)),
	shown: shownCount,
});
// Anything else in these two is left alone, as before they read a body at all.
const allResponsesBody = v.looseObject({ shown: shownCount });
const responseBody = v.looseObject({ shown: v.optional(v.picklist(["complete", "incomplete"])) });
const controllerBody = v.looseObject({ shown: v.optional(v.string()) });
const passwordBody = v.strictObject({
	password: v.pipe(v.string(), v.minCodePoints(1), v.maxCodePoints(1024)),
});

/** Whether this is the signed-in account's password, by Better Auth's own check of it. */
async function passwordIsRight(request: Request, password: string): Promise<boolean> {
	try {
		const checked = await getAuth().api.verifyPassword({
			body: { password },
			headers: request.headers,
		});
		return checked.status === true;
	} catch (error) {
		// It refuses a wrong password by throwing. Anything else is a fault, and not a yes.
		if (error instanceof APIError) return false;
		throw error;
	}
}

/**
 * The answer to a deleted account: done, and the browser's session cookie taken back. The
 * session went with the account, so the cookie opens nothing; it is cleared so that the browser
 * does not go on sending it.
 */
async function signedOut(request: Request): Promise<Response> {
	const headers = new Headers({ "Cache-Control": "no-store" });
	try {
		const cleared = await getAuth().api.signOut({ headers: request.headers, asResponse: true });
		for (const cookie of cleared.headers.getSetCookie()) headers.append("Set-Cookie", cookie);
	} catch {
		// The account is gone either way, and a cookie that names no session is nobody's.
	}
	return Response.json({ deleted: true }, { headers });
}

function json(body: unknown, status = 200): Response {
	return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

/**
 * A CSV file to save. A form's id is lowercase letters, digits, `-` and `_`, so the name needs
 * no quoting. It is never kept by anything between the server and the person.
 */
function csv(name: string, text: string | ReadableStream<Uint8Array>): Response {
	// A byte-order mark first. Without it a spreadsheet opened by double-click reads UTF-8 as
	// the machine's own encoding, and every letter outside ASCII comes out wrong without a
	// word of warning. Tools that read CSV for analysis skip the mark or can be told to.
	return new Response(typeof text === "string" ? `\uFEFF${text}` : text, {
		headers: {
			"Content-Type": "text/csv; charset=utf-8",
			"Content-Disposition": `attachment; filename="${name}.csv"`,
			"Cache-Control": "no-store",
		},
	});
}

/**
 * The responses' file, sent as it is read. The first read is done before the answer starts, so
 * that a failure there is still an error answer. One later breaks the download off, which the
 * browser shows as failed: a file cut short never passes for a finished one.
 */
async function responsesStream(
	definition: Parameters<typeof responsesCsvParts>[0],
	pages: AsyncGenerator<ResponseRecord[], void, void>,
): Promise<ReadableStream<Uint8Array>> {
	const { header, lines } = responsesCsvParts(definition);
	const encoder = new TextEncoder();
	const first = await pages.next();
	return new ReadableStream<Uint8Array>({
		start(controller) {
			controller.enqueue(encoder.encode(`\uFEFF${header}${first.done ? "" : lines(first.value)}`));
			if (first.done) controller.close();
		},
		async pull(controller) {
			try {
				const next = await pages.next();
				if (next.done) controller.close();
				else controller.enqueue(encoder.encode(lines(next.value)));
			} catch (error) {
				console.error(`export: broken off, ${error instanceof Error ? error.name : "failure"}`);
				controller.error(error);
			}
		},
		async cancel() {
			await pages.return();
		},
	});
}

/** The version an export is asked for, as `?v=`. */
function versionAsked(request: Request): string | undefined {
	return new URL(request.url).searchParams.get("v") ?? undefined;
}

/** The one answer for a form that is missing, someone else's, or asked for without a session. */
export function notFound(): Response {
	return json({ error: "Not found." }, 404);
}

/**
 * Whether a request that changes something came from one of this app's own pages. The session
 * cookie is `SameSite=Lax`, which keeps it off the POSTs other sites start in current browsers;
 * the `Origin` header is asked as well, so that an account's forms do not rest on that default.
 */
function fromOwnPage(request: Request): boolean {
	const own = env.BETTER_AUTH_URL
		? new URL(env.BETTER_AUTH_URL).origin
		: new URL(request.url).origin;
	return request.headers.get("Origin") === own;
}

async function read<Shape>(
	request: Request,
	schema: v.GenericSchema<unknown, Shape>,
): Promise<Shape> {
	if (!request.headers.get("Content-Type")?.startsWith("application/json")) {
		throw new Refused(415, "Send JSON.");
	}
	let text: string;
	try {
		// A Tally form's page data runs to a megabyte or two, far more than a respondent's
		// request may be, and only someone signed in gets this far.
		text = await readCapped(request, OWNER_BODY_MAX);
	} catch (error) {
		if (error instanceof TooLarge) {
			throw new Refused(
				413,
				"This is larger than can be sent: the limit is 4 MB. For a saved Tally page, paste only the JSON inside its __NEXT_DATA__ script.",
			);
		}
		throw error;
	}
	let data: unknown;
	try {
		data = JSON.parse(text);
	} catch {
		throw new Refused(400, "This is not JSON.");
	}
	const parsed = v.safeParse(schema, data);
	if (!parsed.success) throw new Refused(400, "This is not what this address takes.");
	return parsed.output;
}

/** The body of a request that may come without one, as from a page that names nothing. */
async function readOptional<Shape>(
	request: Request,
	schema: v.GenericSchema<unknown, Shape>,
): Promise<Shape> {
	if (!request.headers.get("Content-Type")?.startsWith("application/json")) {
		return v.parse(schema, {});
	}
	return read(request, schema);
}

/** What a route gets: who is asking, the request, and the parts of the path it matched. */
type Handler = (user: CurrentUser, request: Request, parts: string[]) => Promise<Response>;

/**
 * The owner's addresses, each as a method and a path under `/api/owner/`. `:` stands for one
 * segment. Every handler that names a form begins with `ownedForm`.
 */
const routes: Array<[method: string, path: string, handler: Handler]> = [
	["POST", "preview", async (_user, request) => json(preview(await read(request, previewBody)))],
	[
		"POST",
		"forms",
		async (user, request) => {
			const { definition } = await read(request, definitionBody);
			const { id, existing } = await createForm(db, user, definition);
			return json({ id }, existing ? 200 : 201);
		},
	],
	["POST", "examples", async (user) => json({ added: await addExamples(db, user) })],
	[
		"POST",
		"forms/:/entry",
		async (user, request, [formId = ""]) => {
			const row = await ownedForm(db, user, formId);
			const { action, generation: shown } = await read(request, entryBody);
			if (row.entryMode === "open" && action !== "open" && !canEnablePrivateEntry())
				throw new Refused(409, "Private entry has not been enabled on this deployment.");
			// Only issuing asks: closing a link or opening the form is never held back.
			if (action === "issue" && shown !== undefined && shown !== row.entryGeneration)
				throw new Refused(
					409,
					"Entry to this form was changed after the page was opened, so no new link was issued and a link given out since still works. Look at how it stands and decide again.",
				);
			const generation = row.entryGeneration + 1;
			const token = action === "issue" ? randomToken(32) : null;
			const contactToken = token ? randomToken(32) : null;
			const expiresAt = token ? Date.now() + 7 * 24 * 60 * 60 * 1000 : null;
			const seal = token ? await sealEntry(row.id, generation, token) : null;
			const changed = await runBatch(
				db,
				entryStatements({
					formId: row.id,
					ownerId: user.id,
					previous: row.entryGeneration,
					generation,
					mode: action === "open" ? "open" : "by-link",
					seal,
					expiresAt,
					now: Date.now(),
					definitionHash: row.definitionHash,
					...(contactToken
						? {
								detachedSeal: await sealDetached(
									row.id,
									row.definitionHash,
									generation,
									contactToken,
								),
							}
						: {}),
				}),
			);
			if (!changed[0] || (contactToken && (!changed[1] || !changed[2])))
				throw new Refused(409, "Entry changed. Try again.");
			return json(
				token
					? {
							mode: "by-link",
							expiresAt,
							link: `${new URL(request.url).origin}/f/${encodeURIComponent(row.id)}#${token}.${row.definitionHash}.${generation}.${contactToken}`,
						}
					: { mode: action === "open" ? "open" : "by-link" },
			);
		},
	],
	[
		"POST",
		"forms/:/definition",
		async (user, request, [formId = ""]) => {
			const row = await ownedForm(db, user, formId);
			const { definition, shown } = await read(request, definitionBody);
			await replaceDefinition(db, row, definition, shown);
			return json({ replaced: true });
		},
	],
	[
		"POST",
		"forms/:/state",
		async (user, request, [formId = ""]) => {
			const row = await ownedForm(db, user, formId);
			const { state } = await read(request, stateBody);
			await setState(db, row, state);
			return json({ state });
		},
	],
	[
		"GET",
		"forms/:/export/responses.csv",
		async (user, request, [formId = ""]) => {
			const row = await ownedForm(db, user, formId);
			const { hash, definition } = await versionOf(db, row, versionAsked(request));
			const text = await responsesStream(definition, recordPages(db, row, hash));
			return csv(`${row.id}-responses-${hash.slice(0, 8)}`, text);
		},
	],
	[
		"GET",
		"forms/:/export/codebook.csv",
		async (user, request, [formId = ""]) => {
			const row = await ownedForm(db, user, formId);
			const { hash, definition } = await versionOf(db, row, versionAsked(request));
			return csv(`${row.id}-codebook-${hash.slice(0, 8)}`, codebookCsv(definition));
		},
	],
	[
		"GET",
		"forms/:/export/detached.csv",
		async (user, _request, [formId = ""]) => {
			const row = await ownedForm(db, user, formId);
			const detached = await loadDetached(db, row);
			if (detached.state !== "shown") {
				throw new Refused(
					409,
					detached.state === "open"
						? "What a form keeps apart can be exported once the form is closed."
						: `What a form keeps apart can be exported once there are ${DETACHED_MIN} rows of it.`,
				);
			}
			return csv(`${row.id}-kept-apart`, detachedCsv(detached.questions, detached.rows));
		},
	],
	[
		"POST",
		"forms/:/machine-keys",
		async (user, _request, [formId = ""]) => {
			const row = await ownedForm(db, user, formId);
			// A key nothing would accept is not handed out.
			if (!machineOrigin()) {
				throw new Refused(
					409,
					"A machine key is read at the address in BETTER_AUTH_URL, and this server has no usable one. Whoever runs it can set it to the https address the forms are run from.",
				);
			}
			const issued = await issueMachineKey(db, user, row);
			// The one time the token is ever shown. It is not in the database, the logs or any
			// later answer: losing it means revoking and issuing another, which costs nothing.
			return json({ ...issued, shown: "once" }, 201);
		},
	],
	[
		"GET",
		"forms/:/machine-keys",
		async (user, _request, [formId = ""]) => {
			const row = await ownedForm(db, user, formId);
			return json({ keys: await listMachineKeys(db, row) });
		},
	],
	[
		"DELETE",
		"forms/:/machine-keys/:",
		async (user, _request, [formId = "", keyId = ""]) => {
			const row = await ownedForm(db, user, formId);
			await revokeMachineKey(db, user, row, keyId);
			return json({ revoked: true });
		},
	],
	[
		"POST",
		"forms/:/controller",
		async (user, request, [formId = ""]) => {
			const row = await ownedForm(db, user, formId);
			const { shown, ...line } = await read(request, controllerBody);
			const parsed = v.safeParse(controllerSchema, line);
			if (!parsed.success) throw new Refused(400, "This is not what this address takes.");
			await setController(db, row, parsed.output, shown);
			return json({ replaced: true });
		},
	],
	[
		"DELETE",
		"forms/:",
		async (user, request, [formId = ""]) => {
			const row = await ownedForm(db, user, formId);
			// The id, typed by the person: the page asks for it, and the server does not take
			// the page's word that it did.
			const { confirm, shown } = await read(request, confirmBody);
			if (confirm.trim().toLowerCase() !== row.id) {
				throw new Refused(400, "Type the form's id exactly as it is shown to delete the form.");
			}
			await deleteForm(db, row, shown);
			return json({ deleted: true });
		},
	],
	[
		"DELETE",
		"account",
		async (user, request) => {
			const { password } = await read(request, passwordBody);
			// The current password, not something a session can read: a session cookie may be
			// stolen, and whoever holds one sees the account's email address. Counted with the
			// tries at changing the password, which ask for the same thing.
			if (!(await env.AUTH_LIMIT.limit({ key: `/change-password ${user.id}` })).success) {
				throw new Refused(429, TOO_MANY_TRIES);
			}
			if (!(await passwordIsRight(request, password))) {
				throw new Refused(403, "The password is not right, so the account was not deleted.");
			}
			await deleteAccount(db, user);
			return signedOut(request);
		},
	],
	[
		"DELETE",
		"forms/:/responses",
		async (user, request, [formId = ""]) => {
			const row = await ownedForm(db, user, formId);
			const { shown } = await readOptional(request, allResponsesBody);
			await deleteAllResponses(db, row, shown);
			return json({ deleted: true });
		},
	],
	[
		"DELETE",
		"forms/:/responses/:",
		async (user, request, [formId = "", responseId = ""]) => {
			const row = await ownedForm(db, user, formId);
			const { shown } = await readOptional(request, responseBody);
			const unfinished = shown === "incomplete";
			if (!(await deleteResponse(db, row, responseId, unfinished))) throw new NotFound();
			return json({ deleted: true });
		},
	],
];

/** Adds a route. The exports register theirs from their own module. */
export function route(method: string, path: string, handler: Handler): void {
	routes.push([method, path, handler]);
}

/** The segments a path matched against a pattern's `:`, or nothing when it does not match. */
function match(pattern: string, path: string): string[] | undefined {
	const wanted = pattern.split("/");
	const given = path.split("/");
	if (wanted.length !== given.length) return undefined;
	const parts: string[] = [];
	for (const [index, segment] of wanted.entries()) {
		const value = given[index] ?? "";
		if (segment === ":") parts.push(decodeURIComponent(value));
		else if (segment !== value) return undefined;
	}
	return parts;
}

/**
 * Everything under `/api/owner/`. Nobody signed in, an unknown address and someone else's form
 * all get the same "not found": the owner's side does not say what exists.
 */
export async function handleOwner(request: Request, path: string): Promise<Response> {
	try {
		const user = await currentUser(request.headers);
		if (!user) return notFound();
		if (request.method !== "GET" && !fromOwnPage(request)) return notFound();
		for (const [method, pattern, handler] of routes) {
			const parts = method === request.method ? match(pattern, path) : undefined;
			if (parts) return await handler(user, request, parts);
		}
		return notFound();
	} catch (error) {
		if (error instanceof NotFound) return notFound();
		if (error instanceof Refused) {
			return json({ error: error.message, problems: error.problems }, error.status);
		}
		console.error(`owner: ${error instanceof Error ? error.name : "failure"}`);
		return json({ error: "Something went wrong on our side." }, 500);
	}
}
