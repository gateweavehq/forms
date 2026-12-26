import { and, eq, isNotNull, lte, or } from "drizzle-orm";
import * as v from "valibot";
import { type Database, runBatch } from "./db";
import { feedbackConnector, feedbackOutbox, response } from "./db/schema";
import { randomToken } from "./secret";
import {
	claimFeedbackStatement,
	endFeedbackStatement,
	finishFeedbackStatement,
} from "./statements";

const WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const LEASE_MS = 30_000;
const MAX_ATTEMPTS = 3;
const BATCH_SIZE = 10;

/** zod's `url()`: anything the URL parser reads. */
function parsesAsUrl(value: string): boolean {
	try {
		new URL(value);
		return true;
	} catch {
		return false;
	}
}

const receipt = v.strictObject({
	state: v.literal("open"),
	filed: v.literal(true),
	issue: v.nullable(
		v.strictObject({
			key: v.pipe(v.string(), v.minCodePoints(1)),
			url: v.pipe(v.string(), v.check(parsesAsUrl)),
		}),
	),
});

/** This module has no route, scheduled caller or default transport. Only tests inject one. */
export interface FeedbackDispatchFixture {
	enabled: boolean;
	origin: string;
	grantReference: string;
	grant: string;
	generation: string;
	now: () => number;
	transport: (request: Request) => Promise<Response>;
	/** A shorter fixture lease exercises timeout behavior without waiting thirty seconds. */
	leaseMs?: number;
	/** Test seam to align workers after the candidate read. */
	beforeClaim?: () => Promise<void>;
	/** Test seam to interleave deletion or authority rotation after a successful claim. */
	beforeSend?: () => Promise<void>;
}

export interface DispatchCounts {
	claimed: number;
	accepted: number;
	retried: number;
	ended: number;
	skipped: number;
}

function approvedUrl(config: FeedbackDispatchFixture, approvedOrigin: string): string | undefined {
	try {
		const url = new URL(config.origin);
		if (
			url.protocol !== "https:" ||
			url.origin !== config.origin ||
			url.origin !== approvedOrigin ||
			url.username ||
			url.password ||
			!config.grantReference ||
			!config.grant ||
			!config.generation
		)
			return undefined;
		return `${url.origin}/api/events`;
	} catch {
		return undefined;
	}
}

function frozen(row: typeof feedbackOutbox.$inferSelect, generation: string): boolean {
	try {
		const value: unknown = JSON.parse(row.payloadJson);
		if (!value || typeof value !== "object") return false;
		const payload = value as Record<string, unknown>;
		return (
			payload.kind === "feedback" &&
			payload.generation === generation &&
			payload.deliveryId === row.deliveryId &&
			payload.sentAt === new Date(row.sentAt).toISOString()
		);
	} catch {
		return false;
	}
}

function retryAfter(value: string | null, now: number): number | undefined {
	if (!value) return undefined;
	if (/^\d+$/.test(value)) return now + Number(value) * 1000;
	const date = Date.parse(value);
	return Number.isFinite(date) ? Math.max(now, date) : undefined;
}

async function boundedReceipt(
	request: Request,
	transport: FeedbackDispatchFixture["transport"],
	limitMs: number,
): Promise<{ result: Response; body?: unknown } | undefined> {
	const controller = new AbortController();
	const boundedRequest = new Request(request, { signal: controller.signal });
	let timer: ReturnType<typeof setTimeout> | undefined;
	const deadline = new Promise<undefined>((resolve) => {
		timer = setTimeout(() => {
			controller.abort();
			resolve(undefined);
		}, limitMs);
	});
	try {
		const operation = (async () => {
			const result = await transport(boundedRequest);
			if (!result.ok) return { result };
			try {
				return { result, body: await result.json() };
			} catch {
				return { result };
			}
		})();
		return await Promise.race([operation, deadline]);
	} catch {
		// Transport errors can contain the bearer or payload and are never inspected.
		return undefined;
	} finally {
		if (timer) clearTimeout(timer);
	}
}

/** At most ten rows and three 30-second leased attempts per row. */
export async function dispatchFeedbackFixture(
	db: Database,
	config: FeedbackDispatchFixture,
): Promise<DispatchCounts> {
	const counts: DispatchCounts = { claimed: 0, accepted: 0, retried: 0, ended: 0, skipped: 0 };
	if (!config.enabled || !approvedUrl(config, config.origin)) return counts;
	const now = config.now();
	const candidates = await db
		.select()
		.from(feedbackOutbox)
		.where(
			or(
				and(eq(feedbackOutbox.state, "pending"), lte(feedbackOutbox.nextAttemptAt, now)),
				and(eq(feedbackOutbox.state, "claimed"), lte(feedbackOutbox.leaseUntil, now)),
			),
		)
		.orderBy(feedbackOutbox.createdAt)
		.limit(BATCH_SIZE);

	for (const row of candidates) {
		const time = config.now();
		const authority = await db
			.select({
				generation: feedbackConnector.generation,
				grantReference: feedbackConnector.grantReference,
				approvedOrigin: feedbackConnector.approvedOrigin,
			})
			.from(feedbackConnector)
			.innerJoin(
				response,
				and(
					eq(response.id, row.responseId),
					eq(response.formId, feedbackConnector.formId),
					isNotNull(response.completedAt),
				),
			)
			.where(eq(feedbackConnector.id, row.connectorId))
			.get();
		const reason =
			time < row.sentAt || time >= row.sentAt + WINDOW_MS
				? "window-expired"
				: row.attempts >= MAX_ATTEMPTS
					? "attempts-exhausted"
					: !authority ||
							authority.generation !== config.generation ||
							authority.grantReference !== config.grantReference ||
							authority.approvedOrigin !== config.origin ||
							row.grantReference !== config.grantReference ||
							row.approvedOrigin !== config.origin ||
							!approvedUrl(config, authority.approvedOrigin ?? "")
						? "authority-changed"
						: !frozen(row, config.generation)
							? "frozen-invalid"
							: undefined;
		if (reason) {
			const [changed] = await runBatch(db, [
				endFeedbackStatement({
					id: row.id,
					state: row.state === "claimed" ? "claimed" : "pending",
					claimId: row.claimId,
					leaseUntil: row.leaseUntil,
					code: reason,
				}),
			]);
			counts.ended += changed ?? 0;
			continue;
		}
		const claimId = randomToken(16);
		await config.beforeClaim?.();
		const [claimed] = await runBatch(db, [
			claimFeedbackStatement({
				id: row.id,
				claimId,
				now: time,
				leaseUntil: time + LEASE_MS,
				generation: config.generation,
				grantReference: config.grantReference,
				approvedOrigin: config.origin,
			}),
		]);
		if (!claimed) {
			counts.skipped++;
			continue;
		}
		counts.claimed++;
		await config.beforeSend?.();
		// A withdrawal or deletion may have committed just after the claim. Read again before
		// handing the frozen bytes to the transport; a send already in flight cannot be recalled.
		const current = await db
			.select()
			.from(feedbackOutbox)
			.where(
				and(
					eq(feedbackOutbox.id, row.id),
					eq(feedbackOutbox.claimId, claimId),
					eq(feedbackOutbox.state, "claimed"),
				),
			)
			.get();
		const stillAuthorized = await db
			.select({ id: feedbackConnector.id })
			.from(feedbackConnector)
			.innerJoin(
				response,
				and(
					eq(response.id, row.responseId),
					eq(response.formId, feedbackConnector.formId),
					isNotNull(response.completedAt),
				),
			)
			.where(
				and(
					eq(feedbackConnector.id, row.connectorId),
					eq(feedbackConnector.generation, config.generation),
					eq(feedbackConnector.grantReference, config.grantReference),
					eq(feedbackConnector.approvedOrigin, config.origin),
				),
			)
			.get();
		if (!current) {
			counts.skipped++;
			continue;
		}
		const url = approvedUrl(config, current.approvedOrigin ?? "");
		if (
			!stillAuthorized ||
			current.grantReference !== config.grantReference ||
			!url ||
			!frozen(current, config.generation)
		) {
			const [changed] = await runBatch(db, [
				finishFeedbackStatement({
					id: current.id,
					claimId,
					state: "ended",
					code:
						stillAuthorized && url && current.grantReference === config.grantReference
							? "frozen-invalid"
							: "authority-changed",
					nextAttemptAt: 0,
					now: config.now(),
				}),
			]);
			counts.ended += changed ?? 0;
			continue;
		}
		const sendAt = config.now();
		if (current.leaseUntil === null || sendAt >= current.leaseUntil) {
			counts.skipped++;
			continue;
		}
		if (sendAt < current.sentAt || sendAt >= current.sentAt + WINDOW_MS) {
			const [changed] = await runBatch(db, [
				finishFeedbackStatement({
					id: current.id,
					claimId,
					state: "ended",
					code: "window-expired",
					nextAttemptAt: 0,
					now: sendAt,
				}),
			]);
			counts.ended += changed ?? 0;
			counts.skipped += changed ? 0 : 1;
			continue;
		}
		const receiptResult = await boundedReceipt(
			new Request(url, {
				method: "POST",
				headers: { Authorization: `Bearer ${config.grant}`, "Content-Type": "application/json" },
				body: current.payloadJson,
				redirect: "manual",
			}),
			config.transport,
			Math.min(current.leaseUntil - sendAt, config.leaseMs ?? LEASE_MS),
		);
		const finishedAt = config.now();
		let code = "transport-failure";
		let accepted = false;
		let transient = true;
		let next = finishedAt + 1000 * 2 ** (current.attempts - 1);
		if (receiptResult) {
			const { result, body } = receiptResult;
			if (
				result.redirected ||
				(result.url && result.url !== url) ||
				(result.status >= 300 && result.status < 400)
			) {
				code = "redirect";
				transient = false;
			} else if (result.ok) {
				if (v.safeParse(receipt, body).success) {
					code = "accepted";
					accepted = true;
					transient = false;
				} else code = "receipt-invalid";
			} else if (result.status === 429) {
				code = "rate-limited";
				next = Math.max(next, retryAfter(result.headers.get("Retry-After"), finishedAt) ?? next);
			} else if (result.status === 408 || result.status >= 500) {
				code = "transient-status";
				next = Math.max(next, retryAfter(result.headers.get("Retry-After"), finishedAt) ?? next);
			} else {
				code =
					result.status === 400
						? "projection-refused"
						: result.status === 404
							? "grant-refused"
							: "permission-refused";
				transient = false;
			}
		}
		const retry = transient && current.attempts < MAX_ATTEMPTS && next < current.sentAt + WINDOW_MS;
		if (transient && !retry)
			code = current.attempts >= MAX_ATTEMPTS ? "attempts-exhausted" : "window-expired";
		const [changed] = await runBatch(db, [
			finishFeedbackStatement({
				id: current.id,
				claimId,
				state: accepted ? "accepted" : retry ? "pending" : "ended",
				code,
				nextAttemptAt: retry ? next : 0,
				now: finishedAt,
			}),
		]);
		if (changed) {
			if (accepted) counts.accepted++;
			else if (retry) counts.retried++;
			else counts.ended++;
		} else counts.skipped++;
	}
	return counts;
}
