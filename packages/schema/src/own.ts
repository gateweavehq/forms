/**
 * The names every object already has a property for. An answer is kept under ids, so an id that
 * is one of these would read what the object inherits where nothing was answered.
 */
export const TAKEN_IDS: readonly string[] = [
	"prototype",
	...Object.getOwnPropertyNames(Object.prototype),
];

/** What a record holds under a key itself, never what it inherits. */
export function ownEntry<T>(
	record: Readonly<Record<string, T>> | undefined,
	key: string,
): T | undefined {
	return record !== undefined && Object.hasOwn(record, key) ? record[key] : undefined;
}
