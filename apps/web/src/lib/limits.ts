/** The most bytes an owner's request may be, for the page to say and the server to hold. */
export const OWNER_BODY_MAX = 4_000_000;

/** A size for a person, rounded up so that one over a limit never reads as the limit. */
export function fileSize(bytes: number): string {
	if (bytes < 1_000_000) return `${Math.ceil(bytes / 1000)} kB`;
	return `${Math.ceil(bytes / 100_000) / 10} MB`;
}
