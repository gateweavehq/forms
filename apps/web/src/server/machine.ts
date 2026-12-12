import { and, desc, eq, isNull } from "drizzle-orm";
import type { CurrentUser } from "./auth";
import type { Database } from "./db";
import { machineKey } from "./db/schema";
import { type FormRow, NotFound } from "./owner";
import { digestOf, machineMatches, randomToken, sealMachine } from "./secret";

/**
 * Machine keys: read-only tokens a form's owner issues for exactly one of their forms, for
 * code that reads results where no person is signed in. Everything a key can do is a GET on
 * the machine addresses (`machine-api.ts`); the owner side here issues, lists and revokes.
 *
 * The token is shown once, at issuance. What the database keeps is a digest to look the row
 * up by and a seal to verify against (`secret.ts`), so neither a copy of the database nor a
 * log of it holds anything that reads a form.
 */

export type MachineKeyRow = typeof machineKey.$inferSelect;

/** The token's shape: a scannable prefix and 32 random bytes, base64url. */
function newToken(): string {
	return `gwf_${randomToken(32)}`;
}

/**
 * A new key for this form, or nothing extra when one more makes no difference. Issuing needs
 * no confirmation beyond the session and the origin check every owner POST already gets: a
 * key can only read, only this form, and revoking it is one address away.
 */
export async function issueMachineKey(
	db: Database,
	user: CurrentUser,
	row: FormRow,
): Promise<{ id: string; token: string; prefix: string; createdAt: number }> {
	const token = newToken();
	const id = randomToken(16);
	const createdAt = Date.now();
	await db.insert(machineKey).values({
		id,
		formId: row.id,
		ownerId: user.id,
		digest: await digestOf(token),
		seal: await sealMachine(id, token),
		prefix: token.slice(0, 12),
		createdAt,
	});
	return { id, token, prefix: token.slice(0, 12), createdAt };
}

/** The keys of one form, newest first — never the tokens, which are not kept. */
export async function listMachineKeys(db: Database, row: FormRow) {
	return db
		.select({
			id: machineKey.id,
			prefix: machineKey.prefix,
			createdAt: machineKey.createdAt,
			revokedAt: machineKey.revokedAt,
		})
		.from(machineKey)
		.where(eq(machineKey.formId, row.id))
		.orderBy(desc(machineKey.createdAt), desc(machineKey.id))
		.all();
}

/**
 * Revokes a key of this form. Scoped by the owner as well as the form, so a guessed id meets
 * the same "not found" as everything else on the owner's side. Revoking what is already
 * revoked answers done, exactly as deleting what is gone would.
 */
export async function revokeMachineKey(
	db: Database,
	user: CurrentUser,
	row: FormRow,
	keyId: string,
): Promise<void> {
	const changed = await db
		.update(machineKey)
		.set({ revokedAt: Date.now() })
		.where(
			and(
				eq(machineKey.id, keyId),
				eq(machineKey.formId, row.id),
				eq(machineKey.ownerId, user.id),
				isNull(machineKey.revokedAt),
			),
		)
		.run();
	if ((changed.meta?.changes ?? 0) === 0) {
		const exists = await db
			.select({ id: machineKey.id })
			.from(machineKey)
			.where(
				and(
					eq(machineKey.id, keyId),
					eq(machineKey.formId, row.id),
					eq(machineKey.ownerId, user.id),
				),
			)
			.get();
		if (!exists) throw new NotFound();
	}
}

/**
 * The live key this bearer token opens for this form, or nothing. The lookup is one indexed
 * read of a constant shape whether the token is good, bad or revoked; the seal is then
 * verified in constant time. A revoked row simply does not match the `revokedAt` condition,
 * so a key stops reading with the statement that revoked it — nothing caches it.
 */
export async function machineKeyFor(
	db: Database,
	token: string,
	formId: string,
): Promise<MachineKeyRow | undefined> {
	if (!token.startsWith("gwf_")) return undefined;
	const row = await db
		.select()
		.from(machineKey)
		.where(
			and(
				eq(machineKey.digest, await digestOf(token)),
				eq(machineKey.formId, formId),
				isNull(machineKey.revokedAt),
			),
		)
		.get();
	if (!row) return undefined;
	if (!(await machineMatches(row.id, token, row.seal))) return undefined;
	return row;
}
