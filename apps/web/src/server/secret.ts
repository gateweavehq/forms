const encoder = new TextEncoder();

/** Bytes as text that is safe in an address: base64url, no padding. */
function toBase64Url(bytes: Uint8Array): string {
	return btoa(String.fromCharCode(...bytes))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replaceAll("=", "");
}

function fromBase64Url(text: string): Uint8Array<ArrayBuffer> | undefined {
	try {
		const raw = atob(text.replaceAll("-", "+").replaceAll("_", "/"));
		return Uint8Array.from(raw, (character) => character.charCodeAt(0));
	} catch {
		return undefined;
	}
}

/** That many random bytes, as text. */
export function randomToken(bytes: number): string {
	return toBase64Url(crypto.getRandomValues(new Uint8Array(bytes)));
}

function key(secret: string): Promise<CryptoKey> {
	return crypto.subtle.importKey(
		"raw",
		encoder.encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign", "verify"],
	);
}

/** What the secret signs: the response it belongs to, so a seal is no use for another one. */
function message(responseId: string): Uint8Array<ArrayBuffer> {
	return encoder.encode(`gateweave-forms response ${responseId}`);
}

/**
 * A token as an id that is written out. One that begins with "-" would be taken for a formula by
 * a spreadsheet, and an export would then have to write it differently from the id itself.
 */
export function asId(token: string): string {
	return token.startsWith("-") ? `_${token.slice(1)}` : token;
}

/**
 * A token worked out from a start's mark, so that the same start sent twice names the same
 * response and gets the same secret, with nothing about either kept. The mark is the key: it is
 * as secret as what comes out of it.
 */
export async function markedToken(mark: string, purpose: string, bytes: number): Promise<string> {
	const signature = await crypto.subtle.sign(
		"HMAC",
		await key(mark),
		encoder.encode(`gateweave-forms start ${purpose}`),
	);
	return toBase64Url(new Uint8Array(signature).slice(0, bytes));
}

/**
 * What the database keeps in place of a response's secret: the response's id, signed with the
 * secret as the key. It proves the secret to whoever presents it and gives nothing away to
 * whoever reads the database.
 */
export async function sealSecret(responseId: string, secret: string): Promise<string> {
	const signature = await crypto.subtle.sign("HMAC", await key(secret), message(responseId));
	return toBase64Url(new Uint8Array(signature));
}

/** Whether this is the response's secret. */
export async function secretMatches(
	responseId: string,
	secret: string,
	seal: string,
): Promise<boolean> {
	const signature = fromBase64Url(seal);
	// An empty key cannot be imported, and nothing was ever sealed with one.
	if (!signature || secret === "") return false;
	// `verify` compares in constant time.
	return crypto.subtle.verify("HMAC", await key(secret), signature, message(responseId));
}

/** A share capability has a separate purpose and is bound to one form and issuance. */
function entryMessage(formId: string, generation: number): Uint8Array<ArrayBuffer> {
	return encoder.encode(`gateweave-forms entry ${formId} ${generation}`);
}

export async function sealEntry(
	formId: string,
	generation: number,
	token: string,
): Promise<string> {
	const signature = await crypto.subtle.sign(
		"HMAC",
		await key(token),
		entryMessage(formId, generation),
	);
	return toBase64Url(new Uint8Array(signature));
}

export async function entryMatches(
	formId: string,
	generation: number,
	token: string,
	seal: string | null,
): Promise<boolean> {
	const signature = seal ? fromBase64Url(seal) : undefined;
	if (!signature || !/^[A-Za-z0-9_-]{43}$/.test(token)) return false;
	return crypto.subtle.verify(
		"HMAC",
		await key(token),
		signature,
		entryMessage(formId, generation),
	);
}

function detachedMessage(
	formId: string,
	hash: string,
	generation: number,
): Uint8Array<ArrayBuffer> {
	return encoder.encode(`gateweave-forms detached ${formId} ${hash} ${generation}`);
}

export async function sealDetached(
	formId: string,
	hash: string,
	generation: number,
	token: string,
): Promise<string> {
	const signature = await crypto.subtle.sign(
		"HMAC",
		await key(token),
		detachedMessage(formId, hash, generation),
	);
	return toBase64Url(new Uint8Array(signature));
}

export async function detachedMatches(
	formId: string,
	hash: string,
	generation: number,
	token: string,
	seal: string,
): Promise<boolean> {
	const signature = fromBase64Url(seal);
	if (!signature || !/^[A-Za-z0-9_-]{43}$/.test(token)) return false;
	return crypto.subtle.verify(
		"HMAC",
		await key(token),
		signature,
		detachedMessage(formId, hash, generation),
	);
}

/** SHA-256 of a token, in hex: how a presented machine token finds its row without being stored. */
export async function digestOf(token: string): Promise<string> {
	const hashed = await crypto.subtle.digest("SHA-256", encoder.encode(token));
	return Array.from(new Uint8Array(hashed), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** A machine key has its own purpose and is bound to the key's id, as every seal is bound. */
function machineMessage(keyId: string): Uint8Array<ArrayBuffer> {
	return encoder.encode(`gateweave-forms machine ${keyId}`);
}

export async function sealMachine(keyId: string, token: string): Promise<string> {
	const signature = await crypto.subtle.sign("HMAC", await key(token), machineMessage(keyId));
	return toBase64Url(new Uint8Array(signature));
}

export async function machineMatches(keyId: string, token: string, seal: string): Promise<boolean> {
	const signature = fromBase64Url(seal);
	if (!signature || token === "") return false;
	return crypto.subtle.verify("HMAC", await key(token), signature, machineMessage(keyId));
}
