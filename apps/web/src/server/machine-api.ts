import { env } from "cloudflare:workers";
import { responsesCsv } from "@gateweave/forms-results";
import { eq } from "drizzle-orm";
import { readCapped, TooLarge } from "./body";
import { createDb, type Database } from "./db";
import { form as forms } from "./db/schema";
import { exactOrigin } from "./embed";
import { machineKeyFor } from "./machine";
import { serveFormMcp } from "./machine-mcp";
import { NotFound } from "./owner";
import { loadRecords, versionOf } from "./results";

/**
 * The machine addresses: what a form's machine key may read, and nothing else. Two GETs per
 * form — its exact definition and state, and the same versioned responses export its owner
 * gets — because that is what answering code needs and no more, and one MCP endpoint for an
 * assistant that reads the same (`machine-mcp.ts`), which is POSTed to as MCP is. There is no
 * write here at all: the strongest statement about what the token cannot mutate is that nothing
 * mutable asks for it.
 *
 * Every failure is the one answer, byte for byte: no token, a bad one, a revoked one, a key
 * for another form, a form that does not exist, an unknown address. Which of them it was is
 * the token's own business.
 */

function json(body: unknown, status = 200): Response {
	return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function notFound(): Response {
	return json({ error: "Not found." }, 404);
}

function bearerToken(request: Request): string | undefined {
	const header = request.headers.get("Authorization");
	if (!header?.startsWith("Bearer ")) return undefined;
	return header.slice("Bearer ".length).trim() || undefined;
}

/** The one form a machine key reads, resolved through the key itself — never by id alone. */
async function keyAndForm(db: Database, request: Request, formId: string) {
	const token = bearerToken(request);
	if (!token) return undefined;
	const key = await machineKeyFor(db, token, formId);
	if (!key) return undefined;
	const row = await db.select().from(forms).where(eq(forms.id, formId)).get();
	if (!row) return undefined;
	return { key, row };
}

function csv(text: string): Response {
	// The same bytes the owner's export gives, byte-order mark first (`owner-api.ts`): machine
	// or spreadsheet, what reads it meets the same shaping either way.
	return new Response(`\uFEFF${text}`, {
		headers: { "Content-Type": "text/csv; charset=utf-8", "Cache-Control": "no-store" },
	});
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

/** An MCP message holds a tool's name and a few short arguments. */
const MCP_BYTES = 16 * 1024;

/**
 * The one origin machine keys are read on: that of BETTER_AUTH_URL, however it is written
 * (a trailing slash names the same origin). None when it is unset, or is not https (or
 * http on this computer).
 */
export function machineOrigin(): string | undefined {
	try {
		return exactOrigin(new URL(env.BETTER_AUTH_URL ?? "").origin);
	} catch {
		return undefined;
	}
}

/**
 * Everything under `/api/machine/`. Reads only; anything but a GET, or a POST of MCP, is the
 * same "not found", so the token cannot mutate because there is no mutable thing it is ever
 * presented to.
 */
export async function handleMachine(request: Request, path: string): Promise<Response> {
	// The owner origin BETTER_AUTH_URL names, enforced here — inside the reached route —
	// because a raw prefix check upstream cannot know which spellings the router accepts.
	// Without the setting there is no owner origin to pin, and the machine addresses serve
	// nothing anywhere. This comes before any database or credential work.
	const ownerOrigin = machineOrigin();
	if (!ownerOrigin || new URL(request.url).origin !== ownerOrigin) return notFound();
	const post = request.method === "POST";
	if (request.method !== "GET" && !post) return notFound();
	try {
		const db = createDb(env.DB);
		const mcp = post ? match("forms/:/mcp", path) : undefined;
		if (mcp) {
			const found = await keyAndForm(db, request, mcp[0] ?? "");
			if (!found) return notFound();
			const body = await readCapped(request, MCP_BYTES);
			const answered = await serveFormMcp(
				db,
				found.row,
				new Request(request.url, { method: "POST", headers: request.headers, body }),
			);
			const headers = new Headers(answered.headers);
			headers.set("Cache-Control", "no-store");
			return new Response(answered.body, { status: answered.status, headers });
		}
		if (post) return notFound();
		let parts = match("forms/:/definition", path);
		if (parts) {
			const found = await keyAndForm(db, request, parts[0] ?? "");
			if (!found) return notFound();
			const { row } = found;
			const { hash, definition } = await versionOf(db, row, undefined);
			return json({ id: row.id, state: row.state, definitionHash: hash, definition });
		}
		parts = match("forms/:/export/responses.csv", path);
		if (parts) {
			const found = await keyAndForm(db, request, parts[0] ?? "");
			if (!found) return notFound();
			const { row } = found;
			const asked = new URL(request.url).searchParams.get("v") ?? undefined;
			const { hash, definition } = await versionOf(db, row, asked);
			const records = await loadRecords(db, row, hash);
			return csv(responsesCsv(definition, records));
		}
		return notFound();
	} catch (error) {
		if (error instanceof NotFound) return notFound();
		if (error instanceof TooLarge) return json({ error: "Too large." }, 413);
		console.error(`machine: ${error instanceof Error ? error.name : "failure"}`);
		return json({ error: "Something went wrong on our side." }, 500);
	}
}
