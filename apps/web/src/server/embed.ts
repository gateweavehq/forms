import { env } from "cloudflare:workers";
import { acceptedEmbedContext, type Definition, type EmbedContext } from "@gateweave/forms-schema";
import { findForm } from "./forms";

export type { EmbedContext };

export function exactOrigin(value?: string): string | undefined {
	if (!value) return undefined;
	try {
		const parsed = new URL(value);
		const secure =
			parsed.protocol === "https:" ||
			(parsed.protocol === "http:" &&
				["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname));
		return secure && parsed.origin === value ? value : undefined;
	} catch {
		return undefined;
	}
}

export function embedOrigins(): { owner: string; respondent: string } | undefined {
	const owner = exactOrigin(env.BETTER_AUTH_URL);
	const respondent = exactOrigin(env.FORMS_RESPONDENT_ORIGIN);
	return owner && respondent && owner !== respondent ? { owner, respondent } : undefined;
}

export function acceptedContext(definition: Definition, value: unknown): EmbedContext | undefined {
	return acceptedEmbedContext(definition, value);
}

export function exactRegisteredHost(definition: Definition): string | undefined {
	const host = definition.embed?.origin;
	const origins = embedOrigins();
	return origins && host && exactOrigin(host) && host !== origins.respondent ? host : undefined;
}

/** No dynamic path, query or fragment is accepted as a host-supplied route. */
export function embedFormPath(pathname: string): string | undefined {
	const match =
		/^\/f\/([a-z0-9][a-z0-9_-]{0,63})(?:\/(?:consent|stored|r\/[A-Za-z0-9_-]{16}))?\/?$/.exec(
			pathname,
		);
	return match?.[1];
}

/** The current, published form must name this exact parent origin on every document. */
export async function registeredHost(pathname: string): Promise<string | undefined> {
	const id = embedFormPath(pathname);
	if (!id) return undefined;
	let form: Awaited<ReturnType<typeof findForm>>;
	try {
		form = await findForm(id);
	} catch {
		return undefined;
	}
	if (!form || form.state === "draft") return undefined;
	if (form.entryMode !== "open" && /^\/f\/[^/]+\/?$/.test(pathname)) return undefined;
	return exactRegisteredHost(form.definition);
}
