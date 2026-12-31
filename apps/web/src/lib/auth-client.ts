import { createAuthClient } from "better-auth/react";

export const authClient = createAuthClient();

/**
 * The client answers a refusal with `error`, but throws when a request gets no answer at all,
 * which passes every `error` check: the page says nothing and stays busy. This makes that an
 * answer too, with status 0.
 */
export function answered<Result>(request: Promise<Result>) {
	return request.catch(() => ({ data: null, error: { status: 0, code: undefined } }));
}
