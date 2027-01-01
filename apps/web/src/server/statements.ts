/**
 * The statements that have to ask again what the code around them already checked.
 *
 * A request reads a row, decides, and writes. Another request can change that row in between:
 * close the form, complete the response, delete the form. So each statement here carries the
 * condition it was decided under, and changes nothing when it no longer holds.
 *
 * They are kept apart from the code that decides, as plain SQL with its values, so that a test
 * can run them in the losing order (the other request first) against the migrated database,
 * which no pair of real requests can be made to do on purpose. Nothing here imports the
 * Worker's runtime.
 */

export interface Statement {
	sql: string;
	params: Array<string | number | null>;
}

export interface CompletionCopy {
	previewId: string;
	definitionHash: string;
	formId: string;
	outboxId: string;
	connectorId: string;
	generation: string;
	projection: string;
	deliveryId: string;
	sentAt: number;
	payload: string;
}

/** A single conditional write is the dispatcher's lease and authority check. */
export function claimFeedbackStatement(input: {
	id: string;
	claimId: string;
	now: number;
	leaseUntil: number;
	generation: string;
	grantReference: string;
	approvedOrigin: string;
}): Statement {
	return {
		sql: `UPDATE feedback_outbox SET state = ?1, claim_id = ?2, lease_until = ?3,
			attempts = attempts + 1 WHERE id = ?4 AND attempts < ?5
			AND next_attempt_at <= ?6 AND sent_at <= ?6 AND sent_at > ?7
			AND (state = ?8 OR (state = ?1 AND lease_until <= ?6))
			AND EXISTS (SELECT 1 FROM response JOIN feedback_connector
			ON feedback_connector.id = feedback_outbox.connector_id
			WHERE response.id = feedback_outbox.response_id
			AND response.completed_at IS NOT NULL
			AND response.form_id = feedback_connector.form_id
			AND feedback_connector.generation = ?9
			AND feedback_connector.grant_reference = ?10
			AND feedback_connector.approved_origin = ?11)
			AND grant_reference = ?10 AND approved_origin = ?11`,
		params: [
			"claimed",
			input.claimId,
			input.leaseUntil,
			input.id,
			3,
			input.now,
			input.now - 7 * 24 * 60 * 60 * 1000,
			"pending",
			input.generation,
			input.grantReference,
			input.approvedOrigin,
		],
	};
}

/** A late acknowledgement cannot change a replacement claim or a deleted row. */
export function finishFeedbackStatement(input: {
	id: string;
	claimId: string;
	state: "pending" | "accepted" | "ended";
	code: string;
	nextAttemptAt: number;
	now: number;
}): Statement {
	return {
		sql: `UPDATE feedback_outbox SET state = ?1, claim_id = NULL, lease_until = NULL,
			next_attempt_at = ?2, result_code = ?3,
			payload_json = CASE WHEN ?1 = ?7 THEN ?8 ELSE payload_json END
			WHERE id = ?4 AND claim_id = ?5 AND state = ?6 AND lease_until > ?9`,
		params: [
			input.state,
			input.nextAttemptAt,
			input.code,
			input.id,
			input.claimId,
			"claimed",
			"ended",
			"",
			input.now,
		],
	};
}

/** Ends a row only if the state read before deciding still holds. */
export function endFeedbackStatement(input: {
	id: string;
	state: "pending" | "claimed";
	claimId: string | null;
	leaseUntil: number | null;
	code: string;
}): Statement {
	return {
		sql: `UPDATE feedback_outbox SET state = ?1, claim_id = NULL, lease_until = NULL,
			payload_json = ?2, result_code = ?3
			WHERE id = ?4 AND state = ?5 AND claim_id IS ?6 AND lease_until IS ?7`,
		params: ["ended", "", input.code, input.id, input.state, input.claimId, input.leaseUntil],
	};
}

/**
 * Ends the copies whose seven days to be sent are over and that nothing accepted, which clears
 * them. Only those that ran out lately: older ones from before this clean-up are left as they are.
 */
export function expireFeedbackStatement(sentBy: number, sentAfter: number): Statement {
	return {
		sql: `UPDATE feedback_outbox SET state = ?1, claim_id = NULL, lease_until = NULL,
			payload_json = ?2, result_code = ?3
			WHERE state IN (?4, ?5) AND sent_at <= ?6 AND sent_at > ?7`,
		params: ["ended", "", "window-expired", "pending", "claimed", sentBy, sentAfter],
	};
}

/** The values read before the batch, in the order copyMatches asks for them again inside it. */
function copyParams(copy: CompletionCopy): Array<string | number | null> {
	return [
		copy.previewId,
		copy.projection,
		copy.connectorId,
		copy.generation,
		copy.definitionHash,
		copy.formId,
	];
}

function copyMatches(responseAt: number, revisionAt: number, firstAt: number): string {
	const previewAt = firstAt;
	const projectionAt = firstAt + 1;
	const connectorAt = firstAt + 2;
	const generationAt = firstAt + 3;
	const definitionAt = firstAt + 4;
	const formAt = firstAt + 5;
	return `EXISTS (SELECT 1 FROM feedback_preview
		JOIN feedback_connector ON feedback_connector.id = feedback_preview.connector_id
		WHERE feedback_preview.id = ?${previewAt}
		AND feedback_preview.response_id = ?${responseAt}
		AND feedback_preview.answer_revision = ?${revisionAt}
		AND feedback_preview.projection_json = ?${projectionAt}
		AND feedback_preview.connector_id = ?${connectorAt}
		AND feedback_connector.id = ?${connectorAt}
		AND feedback_connector.generation = ?${generationAt}
		AND feedback_preview.connector_generation = ?${generationAt}
		AND feedback_preview.definition_hash = ?${definitionAt}
		AND feedback_connector.form_id = ?${formAt}
		AND feedback_connector.version = feedback_preview.connector_version
		AND feedback_connector.grant_reference IS feedback_preview.grant_reference
		AND feedback_connector.approved_origin IS feedback_preview.approved_origin)`;
}

/**
 * Take back unreached answers, freeze any chosen feedback copy, and sum the remaining time under
 * the same completion guard. When a copy is chosen, every write also asks for its exact preview
 * and connector version: the copy and completion are in the batch together or not at all.
 */
export function completeStatements(
	id: string,
	answerRevision: number,
	stale: readonly { questionId: string; itemId: string }[],
	now: number,
	copy?: CompletionCopy,
): Statement[] {
	const openAtRevision = "id = ?1 AND answer_revision = ?2 AND completed_at IS NULL";
	const copyOpen = copy
		? `EXISTS (SELECT 1 FROM response WHERE id = ?2 AND answer_revision = ?13 AND completed_at IS NULL)
			AND ${copyMatches(2, 13, 7)}`
		: "";
	return [
		...stale.map(({ questionId, itemId }) => {
			if (!copy) {
				return {
					sql: `DELETE FROM answer WHERE response_id = ?1 AND question_id = ?3 AND item_id = ?4
						AND EXISTS (SELECT 1 FROM response WHERE ${openAtRevision})`,
					params: [id, answerRevision, questionId, itemId],
				};
			}
			return {
				sql: `DELETE FROM answer WHERE response_id = ?1 AND question_id = ?3 AND item_id = ?4
					AND EXISTS (SELECT 1 FROM response WHERE ${openAtRevision}) AND ${copyMatches(1, 2, 5)}`,
				params: [id, answerRevision, questionId, itemId, ...copyParams(copy)],
			};
		}),
		...(copy
			? [
					{
						sql: `INSERT INTO feedback_outbox
							(id, response_id, connector_id, delivery_id, sent_at, payload_json, created_at,
							grant_reference, approved_origin)
							SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?5,
							(SELECT grant_reference FROM feedback_connector WHERE id = ?3),
							(SELECT approved_origin FROM feedback_connector WHERE id = ?3)
							WHERE ${copyOpen}`,
						params: [
							copy.outboxId,
							id,
							copy.connectorId,
							copy.deliveryId,
							copy.sentAt,
							copy.payload,
							...copyParams(copy),
							answerRevision,
						],
					},
				]
			: []),
		copy
			? {
					sql: `UPDATE response SET completed_at = ?3, updated_at = ?3,
						reached_active_ms = (SELECT COALESCE(SUM(active_ms), 0) FROM answer WHERE response_id = ?1)
						WHERE ${openAtRevision} AND ${copyMatches(1, 2, 4)}`,
					params: [id, answerRevision, now, ...copyParams(copy)],
				}
			: {
					sql: `UPDATE response SET completed_at = ?3, updated_at = ?3,
						reached_active_ms = (SELECT COALESCE(SUM(active_ms), 0) FROM answer WHERE response_id = ?1)
						WHERE ${openAtRevision}`,
					params: [id, answerRevision, now],
				},
		{
			sql: `DELETE FROM feedback_preview WHERE response_id = ?1
				AND EXISTS (SELECT 1 FROM response WHERE id = ?1 AND completed_at IS NOT NULL)`,
			params: [id],
		},
	];
}

/** Stores the exact feedback copy a respondent was shown, while its revision is still current. */
export function feedbackPreviewStatement(preview: {
	id: string;
	responseId: string;
	formId: string;
	connectorId: string;
	connectorVersion: number;
	connectorGeneration: string;
	grantReference: string | null;
	approvedOrigin: string | null;
	definitionHash: string;
	answerRevision: number;
	includeNote: boolean;
	projection: string;
	now: number;
}): Statement[] {
	const values = [
		preview.responseId,
		preview.connectorId,
		preview.connectorVersion,
		preview.definitionHash,
		preview.answerRevision,
		preview.formId,
		preview.connectorGeneration,
		preview.grantReference,
		preview.approvedOrigin,
	];
	const current = `EXISTS (SELECT 1 FROM response WHERE id = ?1 AND answer_revision = ?5
		AND definition_hash = ?4 AND completed_at IS NULL)
		AND EXISTS (SELECT 1 FROM feedback_connector WHERE id = ?2 AND form_id = ?6
		AND version = ?3 AND generation = ?7 AND grant_reference IS ?8 AND approved_origin IS ?9)`;
	return [
		// A new preview supersedes earlier ones for the same response, under the same guard. Keeping
		// every preview would let whoever holds the response secret accumulate rows without bound.
		{
			sql: `DELETE FROM feedback_preview WHERE response_id = ?1 AND ${current}`,
			params: values,
		},
		{
			sql: `INSERT INTO feedback_preview
				(id, response_id, connector_id, connector_version, definition_hash, answer_revision,
				include_note, projection_json, created_at, connector_generation, grant_reference, approved_origin)
				SELECT ?10, ?1, ?2, ?3, ?4, ?5, ?11, ?12, ?13, ?7, ?8, ?9
				WHERE ${current}`,
			params: [...values, preview.id, preview.includeNote ? 1 : 0, preview.projection, preview.now],
		},
	];
}

export interface EntryAuthority {
	entryMode?: "open" | "by-link";
	entrySeal?: string | null;
	entryGeneration?: number;
	entryExpiresAt?: number | null;
}

export interface DetachedAuthority {
	hash: string;
	generation: number;
	seal: string;
	entrySeal: string;
	entryExpiresAt: number;
}

/** An owner's new seal and shared contact seal are written only for the generation read. */
export function entryStatements(change: {
	formId: string;
	ownerId: string;
	previous: number;
	generation: number;
	mode: "open" | "by-link";
	seal: string | null;
	expiresAt: number | null;
	definitionHash?: string;
	detachedSeal?: string;
	now: number;
}): Statement[] {
	const update: Statement = {
		sql: `UPDATE form SET entry_mode = ?1, entry_seal = ?2,
			entry_expires_at = ?3, entry_generation = ?4, updated_at = ?8
			WHERE id = ?5 AND owner_id = ?6 AND entry_generation = ?7
			AND (?9 IS NULL OR definition_hash = ?9)`,
		params: [
			change.mode,
			change.seal,
			change.expiresAt,
			change.generation,
			change.formId,
			change.ownerId,
			change.previous,
			change.now,
			change.definitionHash ?? null,
		],
	};
	if (change.mode !== "by-link" || !change.definitionHash) return [update];
	const markPrivate: Statement = {
		sql: `UPDATE definition SET entry_private = 1 WHERE form_id = ?1 AND hash = ?2
			AND EXISTS (SELECT 1 FROM form WHERE id = ?1 AND definition_hash = ?2
			AND owner_id = ?3 AND entry_generation = ?4 AND entry_seal IS ?5 AND entry_mode = ?6)`,
		params: [
			change.formId,
			change.definitionHash,
			change.ownerId,
			change.generation,
			change.seal,
			change.mode,
		],
	};
	if (!change.detachedSeal || !change.seal) return [update, markPrivate];
	return [
		update,
		{
			sql: `INSERT INTO detached_capability (form_id, definition_hash, generation, seal)
			SELECT ?1, ?2, ?3, ?4 WHERE EXISTS (SELECT 1 FROM form WHERE id = ?1
			AND definition_hash = ?2 AND owner_id = ?5 AND entry_generation = ?3
			AND entry_seal = ?6 AND entry_mode = ?7)`,
			params: [
				change.formId,
				change.definitionHash,
				change.generation,
				change.detachedSeal,
				change.ownerId,
				change.seal,
				change.mode,
			],
		},
		markPrivate,
	];
}

function databaseNow(clock: number, scale: number): string {
	return `round(unixepoch(?${clock}) * ?${scale})`;
}

function entryGuard(first: number, definition?: string): string {
	const mode = `?${first}`;
	return `EXISTS (SELECT 1 FROM form WHERE id = ?2 AND state = 'open'
		AND entry_mode = ${mode} AND entry_seal IS ?${first + 1}
		AND entry_generation = ?${first + 2} AND entry_expires_at IS ?${first + 3}
		AND (${mode} = 'open' OR (entry_expires_at > ${databaseNow(first + 4, first + 5)}${definition ? ` AND definition_hash = ${definition}` : ""})))`;
}

/** A marked send owns one slot in its form, regardless of the answers in a later request. */
const DETACHED_SAVE_UNUSED = `(?4 IS NULL OR NOT EXISTS (
	SELECT 1 FROM detached_answer WHERE form_id = ?2 AND save_id = ?4))`;

/**
 * Starts a response to a form that has a row: its definition, kept once per content, and the
 * response. Both only while the form is still there and open. The last statement is the
 * response's; it changes no row when the form was closed or deleted since it was read.
 */
export function startStatements(
	start: {
		id: string;
		formId: string;
		hash: string;
		json: string;
		answersVersion: number;
		seal: string;
		device: string;
		embedContext?: string | null;
		embedOrigin?: string | null;
		now: number;
	} & EntryAuthority,
): Statement[] {
	const entry = [
		start.entryMode ?? "open",
		start.entrySeal ?? null,
		start.entryGeneration ?? 0,
		start.entryExpiresAt ?? null,
		"subsec",
		1000,
	];
	return [
		{
			sql: `INSERT INTO definition (hash, form_id, json) SELECT ?1, ?2, ?3 WHERE ${entryGuard(4, "?1")}
				AND (?10 IS NULL OR EXISTS (SELECT 1 FROM form WHERE id = ?2 AND definition_hash = ?1))
				ON CONFLICT (hash) DO NOTHING`,
			params: [start.hash, start.formId, start.json, ...entry, start.embedOrigin ?? null],
		},
		{
			sql: `INSERT INTO response
					(id, form_id, definition_hash, answers_version, secret_seal, device, created_at, updated_at, embed_context)
				SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7, ?14 WHERE ${entryGuard(8, "?3")}
				AND (?16 IS NULL OR (EXISTS (SELECT 1 FROM form WHERE id = ?2 AND definition_hash = ?3)
				AND EXISTS (SELECT 1 FROM definition WHERE hash = ?3
				AND json_extract(json, ?15) = ?16)))
				ON CONFLICT (id) DO NOTHING`,
			params: [
				start.id,
				start.formId,
				start.hash,
				start.answersVersion,
				start.seal,
				start.device,
				start.now,
				...entry,
				start.embedContext ?? null,
				"$.embed.origin",
				start.embedOrigin ?? null,
			],
		},
	];
}

/** Stores what a form with a row keeps apart, only while that form is still there and open. */
export function keepApartStatement(
	row: {
		id: number;
		formId: string;
		answers: string;
		save?: string;
	} & EntryAuthority,
): Statement {
	return {
		sql: `INSERT INTO detached_answer (id, form_id, answers, save_id) SELECT ?1, ?2, ?3, ?4
			WHERE ${entryGuard(5)} AND ${DETACHED_SAVE_UNUSED}`,
		params: [
			row.id,
			row.formId,
			row.answers,
			row.save ?? null,
			row.entryMode ?? "open",
			row.entrySeal ?? null,
			row.entryGeneration ?? 0,
			row.entryExpiresAt ?? null,
			"subsec",
			1000,
		],
	};
}

/** Stores what an example served from its file keeps apart. There is no form row to ask. */
export function keepApartExampleStatement(row: {
	id: number;
	formId: string;
	answers: string;
	save?: string;
}): Statement {
	return {
		sql: `INSERT INTO detached_answer (id, form_id, answers, save_id) SELECT ?1, ?2, ?3, ?4
			WHERE ${DETACHED_SAVE_UNUSED}`,
		params: [row.id, row.formId, row.answers, row.save ?? null],
	};
}

/** The contact seal accepts a save only during its live form entry generation. */
export function keepApartLeaseStatement(
	row: { id: number; formId: string; answers: string; save?: string } & DetachedAuthority,
): Statement {
	return {
		sql: `INSERT INTO detached_answer (id, form_id, answers, save_id) SELECT ?1, ?2, ?3, ?4
			WHERE ${DETACHED_SAVE_UNUSED} AND EXISTS (
			SELECT 1 FROM form WHERE id = ?2 AND state = 'open' AND entry_mode = ?10
			AND definition_hash = ?5 AND entry_generation = ?6 AND entry_seal = ?8
			AND entry_expires_at = ?9 AND entry_expires_at > ${databaseNow(11, 12)}) AND EXISTS (
			SELECT 1 FROM detached_capability WHERE form_id = ?2 AND definition_hash = ?5
			AND generation = ?6 AND seal = ?7)`,
		params: [
			row.id,
			row.formId,
			row.answers,
			row.save ?? null,
			row.hash,
			row.generation,
			row.seal,
			row.entrySeal,
			row.entryExpiresAt,
			"by-link",
			"subsec",
			1000,
		],
	};
}

/**
 * Withdraws a response: the count on its definition, its answers, and the response, in that
 * order. `afterCompletion` is what the code decided from the form and the definition it read:
 * whether a complete response may go. Each statement asks again whether the response is still
 * unfinished or, for a complete one, whether its form is still not closed ("no form that is
 * not open", because an example served from its file has no row and is open). The last
 * statement is the response's; it changes no row when the answer has become no.
 */
export function withdrawStatements(withdrawal: {
	responseId: string;
	definitionHash: string;
	afterCompletion: boolean;
}): Statement[] {
	const allowed = `(completed_at IS NULL OR (?2 = 1 AND NOT EXISTS (
		SELECT 1 FROM form WHERE form.id = response.form_id AND form.state <> 'open')))`;
	const still = `EXISTS (SELECT 1 FROM response WHERE id = ?1 AND ${allowed})`;
	const may = withdrawal.afterCompletion ? 1 : 0;
	return [
		{
			sql: `UPDATE definition SET withdrawn = withdrawn + 1 WHERE hash = ?3 AND ${still}`,
			params: [withdrawal.responseId, may, withdrawal.definitionHash],
		},
		// Said, not left to the table's ON DELETE: what a person takes back must not depend on
		// a database setting being on.
		{
			sql: `DELETE FROM answer WHERE response_id = ?1 AND ${still}`,
			params: [withdrawal.responseId, may],
		},
		{
			sql: `DELETE FROM response_save WHERE response_id = ?1 AND ${still}`,
			params: [withdrawal.responseId, may],
		},
		// No sender exists in this slice, so every copy here is unclaimed. One that completion
		// froze but the person then takes back is removed with the response.
		{
			sql: `DELETE FROM feedback_outbox WHERE response_id = ?1 AND ${still}`,
			params: [withdrawal.responseId, may],
		},
		{
			sql: `DELETE FROM feedback_preview WHERE response_id = ?1 AND ${still}`,
			params: [withdrawal.responseId, may],
		},
		{
			sql: `DELETE FROM response WHERE id = ?1 AND ${allowed}`,
			params: [withdrawal.responseId, may],
		},
	];
}

/**
 * Deletes one part of the demo's old responses: at most `limit` of them, the oldest first. The
 * answers go first and by name, not left to the table's ON DELETE; until the responses go, last,
 * every statement picks the same ones. What is kept apart has no time by design, so the demo
 * deletes all of it every run, in parts of the same size: never with an added time that would
 * pair it more closely with its response. The last two statements say how much was left to take:
 * the responses', then what is kept apart.
 */
export function demoRetentionStatements(cutoff: number, limit: number): Statement[] {
	const oldest = "SELECT id FROM response WHERE created_at < ?1 ORDER BY created_at, id LIMIT ?2";
	const params = [cutoff, limit];
	return [
		{ sql: `DELETE FROM answer WHERE response_id IN (${oldest})`, params },
		{ sql: `DELETE FROM response_save WHERE response_id IN (${oldest})`, params },
		{ sql: `DELETE FROM feedback_outbox WHERE response_id IN (${oldest})`, params },
		{ sql: `DELETE FROM feedback_preview WHERE response_id IN (${oldest})`, params },
		{ sql: `DELETE FROM response WHERE id IN (${oldest})`, params },
		{
			sql: "DELETE FROM detached_answer WHERE id IN (SELECT id FROM detached_answer LIMIT ?1)",
			params: [limit],
		},
	];
}

/**
 * Gives a form a new definition: the definition's row, and the form pointing at it. Both only
 * while the form is still there, still this account's, and (for a definition that does not say
 * who runs the form) not open. The row is conditional as well as the pointer: a definition
 * written for a form that was deleted a moment ago would lie under its id, and whoever used
 * the id next would be shown it as a version of theirs. The last statement is the form's; it
 * changes no row when the replace lost.
 */
export function replaceDefinitionStatements(replace: {
	formId: string;
	ownerId: string;
	hash: string;
	json: string;
	title: string;
	hasController: boolean;
	now: number;
	/** The definition the form must still point at, when the request named the one it saw. */
	expected?: string;
}): Statement[] {
	const may = `(?5 = 1 OR state <> 'open') AND (?7 IS NULL OR definition_hash = ?7)`;
	const controller = replace.hasController ? 1 : 0;
	return [
		{
			sql: `INSERT INTO definition (hash, form_id, json, entry_private)
				SELECT ?1, ?2, ?3, CASE WHEN entry_mode = ?6 THEN 1 ELSE 0 END
				FROM form WHERE id = ?2 AND owner_id = ?4 AND ${may}
				ON CONFLICT (hash) DO UPDATE SET entry_private = 1 WHERE excluded.entry_private = 1`,
			params: [
				replace.hash,
				replace.formId,
				replace.json,
				replace.ownerId,
				controller,
				"by-link",
				replace.expected ?? null,
			],
		},
		{
			// A private link was issued for the old questions and controller. Changing either
			// leaves by-link mode in place but requires an owner to issue a new link.
			sql: `UPDATE form SET definition_hash = ?1, title = ?3, updated_at = ?6,
				entry_seal = CASE WHEN definition_hash <> ?1 THEN NULL ELSE entry_seal END,
				entry_expires_at = CASE WHEN definition_hash <> ?1 THEN NULL ELSE entry_expires_at END,
				entry_generation = entry_generation + CASE WHEN definition_hash <> ?1 THEN 1 ELSE 0 END
				WHERE id = ?2 AND owner_id = ?4 AND ${may}`,
			params: [
				replace.hash,
				replace.formId,
				replace.title,
				replace.ownerId,
				controller,
				replace.now,
				replace.expected ?? null,
			],
		},
	];
}

/**
 * Deletes a form and everything under its id, and retires the id to the account that had it.
 * The answers first and by name, not left to the table's ON DELETE; the id is retired while
 * the form's row can still say whose it was; the form before its definitions, because it
 * points at one of them.
 */
export function deleteFormStatements(form: {
	id: string;
	ownerId: string;
	/** How many responses the page showed: with more than that, nothing is deleted. */
	shown?: number;
}): Statement[] {
	// Still this account's form: nothing is removed under an id that is someone else's by now.
	// And no response the page did not show. The count only falls as the batch deletes, so a
	// batch that passes here once passes in every statement, and one that does not, in none.
	const SEEN = "(?3 IS NULL OR (SELECT count(*) FROM response WHERE form_id = ?1) <= ?3)";
	const OWNED = `EXISTS (SELECT 1 FROM form WHERE id = ?1 AND owner_id = ?2) AND ${SEEN}`;
	return [
		{
			sql: `DELETE FROM answer WHERE response_id IN (SELECT id FROM response WHERE form_id = ?1)
				AND ${OWNED}`,
			params: [form.id, form.ownerId, form.shown ?? null],
		},
		{
			sql: `DELETE FROM response_save WHERE response_id IN (SELECT id FROM response WHERE form_id = ?1)
				AND ${OWNED}`,
			params: [form.id, form.ownerId, form.shown ?? null],
		},
		{
			sql: `DELETE FROM feedback_outbox WHERE response_id IN (SELECT id FROM response WHERE form_id = ?1)
				AND ${OWNED}`,
			params: [form.id, form.ownerId, form.shown ?? null],
		},
		{
			sql: `DELETE FROM feedback_preview WHERE response_id IN (SELECT id FROM response WHERE form_id = ?1)
				AND ${OWNED}`,
			params: [form.id, form.ownerId, form.shown ?? null],
		},
		{
			sql: `DELETE FROM response WHERE form_id = ?1 AND ${OWNED}`,
			params: [form.id, form.ownerId, form.shown ?? null],
		},
		{
			sql: `DELETE FROM feedback_connector WHERE form_id = ?1 AND ${OWNED}`,
			params: [form.id, form.ownerId, form.shown ?? null],
		},
		{
			sql: `DELETE FROM detached_answer WHERE form_id = ?1 AND ${OWNED}`,
			params: [form.id, form.ownerId, form.shown ?? null],
		},
		{
			sql: `DELETE FROM detached_capability WHERE form_id = ?1 AND ${OWNED}`,
			params: [form.id, form.ownerId, form.shown ?? null],
		},
		{
			sql: `INSERT INTO retired_form_id (form_id, owner_id)
				SELECT id, owner_id FROM form WHERE id = ?1 AND owner_id = ?2 AND ${SEEN}
				ON CONFLICT (form_id) DO UPDATE SET owner_id = excluded.owner_id`,
			params: [form.id, form.ownerId, form.shown ?? null],
		},
		{
			sql: `DELETE FROM form WHERE id = ?1 AND owner_id = ?2 AND ${SEEN}`,
			params: [form.id, form.ownerId, form.shown ?? null],
		},
		{
			sql: `DELETE FROM definition WHERE form_id = ?1
				AND NOT EXISTS (SELECT 1 FROM form WHERE id = ?1)`,
			params: [form.id],
		},
	];
}
