import { isNotNull } from "drizzle-orm";
import {
	index,
	integer,
	primaryKey,
	sqliteTable,
	text,
	uniqueIndex,
} from "drizzle-orm/sqlite-core";
import { user } from "./auth-schema";

/**
 * A form's definition as it was when someone started a response on it, under a hash of its
 * content. A form changes: questions are reworded, options added, ids removed. Answers only
 * mean something against the definition they were given to, so each one in use is kept, once,
 * and a response is checked against its own for as long as it is open.
 */
export const definition = sqliteTable(
	"definition",
	{
		/** SHA-256 of the definition's JSON, in hex. */
		hash: text("hash").primaryKey(),
		formId: text("form_id").notNull(),
		/** The definition, as JSON. */
		json: text("json").notNull(),
		/** Once a revision was private, its historical disclosures require a response secret. */
		entryPrivate: integer("entry_private", { mode: "boolean" }).notNull().default(false),
		/**
		 * How many responses to this definition were taken back by the people who gave them.
		 * A number and nothing else: which response, and when, is what withdrawing removes. It
		 * goes up in the statement batch that deletes the response.
		 */
		withdrawn: integer("withdrawn").notNull().default(0),
	},
	(table) => [index("definition_form_idx").on(table.formId)],
);

/**
 * A form someone brought in. Its id is what its address carries (`/f/<id>`) and what
 * `response.form_id` and `definition.form_id` hold, so it never changes; its wording does, by
 * pointing at a newer definition.
 */
export const form = sqliteTable(
	"form",
	{
		id: text("id").primaryKey(),
		/** The one account that may see its results. Teams and sharing are not built. */
		ownerId: text("owner_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		title: text("title").notNull(),
		/** `draft`: not answerable yet. `open`: takes responses. `closed`: takes no new ones. */
		state: text("state", { enum: ["draft", "open", "closed"] }).notNull(),
		/** Entry is open by default; a revoked link leaves the form in by-link mode. */
		entryMode: text("entry_mode", { enum: ["open", "by-link"] })
			.notNull()
			.default("open"),
		entrySeal: text("entry_seal"),
		entryGeneration: integer("entry_generation").notNull().default(0),
		entryExpiresAt: integer("entry_expires_at"),
		/** The definition a new response starts under. */
		definitionHash: text("definition_hash")
			.notNull()
			.references(() => definition.hash),
		createdAt: integer("created_at").notNull(),
		updatedAt: integer("updated_at").notNull(),
	},
	(table) => [index("form_owner_idx").on(table.ownerId)],
);

/** Shared per-version authority for optional answers kept apart. It names no response. */
export const detachedCapability = sqliteTable(
	"detached_capability",
	{
		formId: text("form_id").notNull(),
		definitionHash: text("definition_hash").notNull(),
		generation: integer("generation").notNull(),
		seal: text("seal").notNull(),
	},
	(table) => [primaryKey({ columns: [table.formId, table.definitionHash, table.generation] })],
);

/**
 * One person's pass through one form. It exists from the moment they agree to take part, so
 * that every answer has somewhere to go as it is given.
 *
 * Nothing here says who the person is: no name, no network address, no user agent. `device` is
 * the rough size of the screen they started on, which is what a study needs to compare phones
 * with desks.
 */
export const response = sqliteTable(
	"response",
	{
		/** Random, and in the response's address. */
		id: text("id").primaryKey(),
		formId: text("form_id").notNull(),
		/** The definition the answers are given to: the one the form had at the start. */
		definitionHash: text("definition_hash")
			.notNull()
			.references(() => definition.hash),
		/** The version of the answers' shape (`ANSWERS_VERSION`) this response's rows are in. */
		answersVersion: integer("answers_version").notNull(),
		/** Advanced by the database when an answer is written while this response is open. */
		answerRevision: integer("answer_revision").notNull().default(0),
		/**
		 * What proves the secret without being it (see `server/secret.ts`). The secret itself is
		 * only in the person's address bar.
		 */
		secretSeal: text("secret_seal").notNull(),
		device: text("device", { enum: ["phone", "tablet", "desk"] }).notNull(),
		/** Accepted public product context, fixed when the response starts. No host identity. */
		embedContext: text("embed_context"),
		/** The step the person is on, as the flow names it. Where another device continues. */
		position: text("position"),
		createdAt: integer("created_at").notNull(),
		updatedAt: integer("updated_at").notNull(),
		completedAt: integer("completed_at"),
		/** Active milliseconds of the answers this completed response reaches; null until summarized. */
		reachedActiveMs: integer("reached_active_ms"),
	},
	(table) => [
		index("response_form_idx").on(table.formId),
		// One version's responses in the order of their ids, which results are read in.
		index("response_version_idx").on(table.formId, table.definitionHash, table.id),
		// One version's responses newest first: the results page's read and cursor walk this
		// order, so the page no longer reads and sorts every response of the version.
		index("response_created_idx").on(table.formId, table.definitionHash, table.createdAt, table.id),
		// The owner's form list counts each form's responses and finished ones; both counts
		// come from this index alone, so no response row is read for them.
		index("response_form_completed_idx").on(table.formId, table.completedAt),
	],
);

/** One answer of a response, written when it is given and again when it is changed. */
export const answer = sqliteTable(
	"answer",
	{
		responseId: text("response_id")
			.notNull()
			.references(() => response.id, { onDelete: "cascade" }),
		questionId: text("question_id").notNull(),
		/** The item the answer is about, for a block's question. Empty otherwise. */
		itemId: text("item_id").notNull().default(""),
		/** The value as JSON, or null when the question was shown and left without an answer. */
		value: text("value"),
		/** Milliseconds the question was on screen in a visible tab, over every visit. */
		activeMs: integer("active_ms").notNull().default(0),
		/** How often an answer already given was replaced by a different one. */
		changes: integer("changes").notNull().default(0),
		updatedAt: integer("updated_at").notNull(),
		/**
		 * The mark of the save that last wrote this row: a random code the page made for that one
		 * save, and sends again with it when no reply came. A save that arrives with the mark the
		 * row already has was applied before, so its time is not added again. Null for a row
		 * written before the column existed, or last written by a page that sends no mark. The
		 * next save replaces it, and it is made from nothing about the person or their device.
		 */
		saveId: text("save_id"),
	},
	(table) => [
		primaryKey({ columns: [table.responseId, table.questionId, table.itemId] }),
		// The primary key finds one response's answers. Results are read the other way: every
		// response's answer to one question, for one item.
		index("answer_question_idx").on(table.questionId, table.itemId),
	],
);

/**
 * A marked answer save the database has applied. The row is how a retry is still recognised
 * after another device's save replaced the answer since: the answer's own row can hold only
 * its last save's mark. It holds no answer, no time and nothing about the person or device.
 * It is needed only while the response is open, and goes with the response.
 *
 * `pending` is true only inside the batch that applies the save. The batch makes the row in
 * that state, asks for it in every statement that writes something, and clears it last: two
 * identical saves can neither both apply nor one leave its mark behind unwritten.
 */
export const responseSave = sqliteTable(
	"response_save",
	{
		responseId: text("response_id")
			.notNull()
			.references(() => response.id, { onDelete: "cascade" }),
		questionId: text("question_id").notNull(),
		/** The item the answer is about, for a block's question. Empty otherwise. */
		itemId: text("item_id").notNull().default(""),
		/** The random mark the page made for this save. */
		saveId: text("save_id").notNull(),
		/** Whether the batch that first applies this save is the one writing now. */
		pending: integer("pending", { mode: "boolean" }).notNull(),
	},
	(table) => [
		primaryKey({
			columns: [table.responseId, table.questionId, table.itemId, table.saveId],
		}),
	],
);

/**
 * A reviewed, server-held Track feedback destination for one form. The generation is authority
 * for Track's intake and never leaves the server. Provisioning and rotation are outside this
 * slice; tests seed rows directly.
 */
export const feedbackConnector = sqliteTable(
	"feedback_connector",
	{
		id: text("id").primaryKey(),
		formId: text("form_id").notNull(),
		/** What the preview names as the destination and audience. */
		destination: text("destination").notNull(),
		audience: text("audience").notNull(),
		/** Track's immutable feedback-grant generation. Server-only authority. */
		generation: text("generation").notNull(),
		/** Name of the server-held source grant; no credential is stored here. */
		grantReference: text("grant_reference"),
		/** Exact HTTPS origin approved with the server-held grant. */
		approvedOrigin: text("approved_origin"),
		measureQuestionId: text("measure_question_id").notNull(),
		measureKind: text("measure_kind", { enum: ["choice", "rating"] }).notNull(),
		noteQuestionId: text("note_question_id"),
		/** Approved static context as JSON: product, version, route and plan only. */
		contextJson: text("context_json").notNull(),
		/** Compared again inside completion, so a changed connector cannot use an old preview. */
		version: integer("version").notNull(),
		createdAt: integer("created_at").notNull(),
		updatedAt: integer("updated_at").notNull(),
	},
	(table) => [uniqueIndex("feedback_connector_form_idx").on(table.formId)],
);

/** The exact copy a respondent was shown before choosing to share it. */
export const feedbackPreview = sqliteTable(
	"feedback_preview",
	{
		id: text("id").primaryKey(),
		responseId: text("response_id").notNull(),
		connectorId: text("connector_id").notNull(),
		connectorVersion: integer("connector_version").notNull(),
		definitionHash: text("definition_hash").notNull(),
		answerRevision: integer("answer_revision").notNull(),
		includeNote: integer("include_note", { mode: "boolean" }).notNull(),
		/** Canonical JSON of choice or rating, optional note and approved static context only. */
		projectionJson: text("projection_json").notNull(),
		/** Pin technical authority even if a fixture changes it without advancing version. */
		connectorGeneration: text("connector_generation"),
		grantReference: text("grant_reference"),
		approvedOrigin: text("approved_origin"),
		createdAt: integer("created_at").notNull(),
	},
	(table) => [index("feedback_preview_response_idx").on(table.responseId)],
);

/** One immutable feedback copy waiting for the sender slice to claim it. */
export const feedbackOutbox = sqliteTable(
	"feedback_outbox",
	{
		id: text("id").primaryKey(),
		/** Internal only, so withdrawal before claim can remove the copy. Never in the payload. */
		responseId: text("response_id").notNull(),
		connectorId: text("connector_id").notNull(),
		/** The stable delivery id Track uses to make retries idempotent. */
		deliveryId: text("delivery_id").notNull(),
		/** The frozen send time of the envelope, in milliseconds since the epoch. */
		sentAt: integer("sent_at").notNull(),
		/** Canonical JSON of the exact feedback event, including generation and delivery id. */
		payloadJson: text("payload_json").notNull(),
		createdAt: integer("created_at").notNull(),
		state: text("state", { enum: ["pending", "claimed", "accepted", "ended"] })
			.notNull()
			.default("pending"),
		claimId: text("claim_id"),
		leaseUntil: integer("lease_until"),
		attempts: integer("attempts").notNull().default(0),
		nextAttemptAt: integer("next_attempt_at").notNull().default(0),
		resultCode: text("result_code"),
		/** Null on legacy copies: they have no send authority. */
		grantReference: text("grant_reference"),
		approvedOrigin: text("approved_origin"),
	},
	(table) => [
		uniqueIndex("feedback_outbox_response_idx").on(table.responseId),
		uniqueIndex("feedback_outbox_delivery_idx").on(table.deliveryId),
	],
);

/**
 * The answers a form keeps apart, such as an email address for the results. A row has no
 * response id and no time, and its key is a random number, not the next one: SQLite numbers
 * rows in the order they arrive otherwise, and that order alone would pair each row with the
 * response completed just before it.
 */
export const detachedAnswer = sqliteTable(
	"detached_answer",
	{
		id: integer("id").primaryKey(),
		formId: text("form_id").notNull(),
		/** The answers as JSON, keyed by question id. */
		answers: text("answers").notNull(),
		/**
		 * The random mark of the send that stored this row, while the form is open. It is made
		 * only for these answers, never shared with a response answer's save mark, and is dropped
		 * when the form closes: a lost reply can be told from a second answer until then, and
		 * nothing of the try remains afterwards.
		 */
		saveId: text("save_id"),
	},
	(table) => [
		index("detached_answer_form_idx").on(table.formId),
		uniqueIndex("detached_answer_live_save_idx")
			.on(table.formId, table.saveId)
			.where(isNotNull(table.saveId)),
	],
);

/**
 * The id of a form that was deleted, and the account that had it. Nothing else of the form is
 * kept. An id is a form's address, and old links to it are still out there: an invitation, a
 * copy of a consent. So a deleted form's id can be used again by the account it belonged to
 * and by nobody else, or such a link would open another person's form.
 *
 * `owner_id` does not refer to `user` on purpose: when the account is deleted the row stays,
 * naming an account that is no more, and the id is retired for good.
 */
export const retiredFormId = sqliteTable("retired_form_id", {
	formId: text("form_id").primaryKey(),
	ownerId: text("owner_id").notNull(),
});

/**
 * A read-only machine key for one form, issued by its owner and shown to them once. What is
 * kept proves the token without being it, exactly as a response's secret does: the digest finds
 * the row, the seal verifies the token against it (`server/secret.ts`). The key reads the one
 * form it names — never another of the owner's, never anyone else's — and it cannot write:
 * nothing that mutates asks for it. Revoking is a timestamp, and reads ask for rows without
 * one, so a revoked key stops working with the statement that revokes it.
 */
export const machineKey = sqliteTable(
	"machine_key",
	{
		/** Random, and what the owner revokes by. Not a secret. */
		id: text("id").primaryKey(),
		/** The one form this key reads. Machine access is per form, never per account. */
		formId: text("form_id")
			.notNull()
			.references(() => form.id, { onDelete: "cascade" }),
		/** Who issued it, so the key dies with the account and nothing outlives ownership. */
		ownerId: text("owner_id")
			.notNull()
			.references(() => user.id, { onDelete: "cascade" }),
		/** SHA-256 of the token, in hex: how a presented token finds its row. */
		digest: text("digest").notNull(),
		/** HMAC proof of the token against this row's id, as in `server/secret.ts`. */
		seal: text("seal").notNull(),
		/** The token's first few characters, so the owner can tell keys apart without one. */
		prefix: text("prefix").notNull(),
		createdAt: integer("created_at").notNull(),
		revokedAt: integer("revoked_at"),
	},
	(table) => [uniqueIndex("machine_key_digest_idx").on(table.digest)],
);

/** The last run of each step of the cron, for `GET /health/jobs`: its name, when, and whether it worked. */
export const cronRun = sqliteTable("cron_run", {
	job: text("job").primaryKey(),
	ranAt: integer("ran_at").notNull(),
	ok: integer("ok", { mode: "boolean" }).notNull(),
});
