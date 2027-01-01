import { env } from "cloudflare:workers";
import handler from "@tanstack/react-start/server-entry";
import { inArray, lt } from "drizzle-orm";
import { createDb, runBatch, schema } from "./server/db";
import { deleteExpiredDemoResponses, demoMode } from "./server/demo";
import { embedFormPath, embedOrigins, registeredHost } from "./server/embed";
import { finishAnswer } from "./server/finish-answer";
import { jobsHealth, runSteps, type Step } from "./server/jobs";
import { newNonce, withSecurityHeaders } from "./server/security-headers";
import { expireFeedbackStatement } from "./server/statements";
import { refuseProductionDemoTurnstileTestKeys } from "./server/turnstile";

/**
 * A deployment without its database or its secret cannot keep responses or sign anyone in, so it
 * serves nothing and says why. A branch's Preview is such a deployment.
 */
function notSetUp() {
	return new Response(
		"This deployment has no database or no BETTER_AUTH_SECRET, so it serves nothing.\n",
		{ status: 503, headers: { "content-type": "text/plain; charset=utf-8" } },
	);
}

function denied(): Response {
	return new Response("<!doctype html><title>Not found</title><p>Not found</p>", {
		status: 404,
		headers: {
			"Content-Type": "text/html; charset=utf-8",
			"Cache-Control": "private, no-store",
			"Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'; sandbox",
			"X-Frame-Options": "DENY",
		},
	});
}

/** Sessions deleted by one statement, and statements in one run. The next run takes the rest. */
const SESSION_BATCH = 500;
const SESSION_BATCHES = 20;

/** A session past its end signs nobody in, and its row would otherwise stay until a sign-out. */
async function deleteEndedSessions(now = new Date()): Promise<void> {
	const db = createDb(env.DB);
	const { session } = schema;
	const ended = db
		.select({ id: session.id })
		.from(session)
		.where(lt(session.expiresAt, now))
		.limit(SESSION_BATCH);
	for (let batch = 0; batch < SESSION_BATCHES; batch++) {
		const { meta } = await db.delete(session).where(inArray(session.id, ended));
		if (meta.changes < SESSION_BATCH) return;
	}
	throw new Error("More sessions have ended than one run deletes");
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** A feedback copy is sent within seven days or not at all, and one that was not is cleared. */
async function expireFeedback(now = Date.now()): Promise<void> {
	const over = now - 7 * DAY_MS;
	await runBatch(createDb(env.DB), [expireFeedbackStatement(over, over - 2 * DAY_MS)]);
}

/** What has run out of time. One of the two failing does not hold back the other. */
async function clearEnded(): Promise<void> {
	const done = await Promise.allSettled([deleteEndedSessions(), expireFeedback()]);
	const failed = done.find((result) => result.status === "rejected");
	if (failed) throw failed.reason;
}

/** The cron's steps. Only the demo deletes responses, and that step goes first. */
function cronSteps(): Step[] {
	// The name stays as monitors know it, though the step clears expired feedback copies too.
	const sessions: Step = { name: "ended-sessions", run: clearEnded };
	if (!demoMode()) return [sessions];
	return [{ name: "demo-retention", run: () => deleteExpiredDemoResponses() }, sessions];
}

/** `GET /health/jobs`. The demo's cron runs every hour, every other deployment's once a day. */
function health(): Promise<Response> {
	return jobsHealth(
		createDb(env.DB),
		cronSteps().map((step) => step.name),
		demoMode() ? 60 : 24 * 60,
	);
}

export default {
	async fetch(request) {
		refuseProductionDemoTurnstileTestKeys(env);
		const url = new URL(request.url);
		const asksForJobs =
			url.pathname === "/health/jobs" && (request.method === "GET" || request.method === "HEAD");
		// Without a database the jobs cannot be read, and the answer says so with an empty list.
		if (!env.DB || !env.BETTER_AUTH_SECRET) return asksForJobs ? health() : notSetUp();
		const origins = embedOrigins();
		if (env.FORMS_RESPONDENT_ORIGIN !== undefined && !origins) return denied();
		const respondent = origins && url.origin === origins.respondent;
		if (asksForJobs && !respondent) {
			return withSecurityHeaders(request, await health(), newNonce());
		}
		let cleanRequest: Request = request;
		// Owner origin: /login, /account, /forms/*, /api/auth/*, /api/owner/* and
		// /_serverFn/* (including owner RPC and actions). Respondent origin: registered
		// /f/* documents, /api/forms/*, /api/responses/* and static assets. A forged
		// Cookie or Sec-Fetch-Site header cannot cross this gate.
		if (origins && url.origin !== origins.owner && !respondent) return denied();
		if (respondent) {
			const formDocument = request.method === "GET" && embedFormPath(url.pathname);
			const publicAsset =
				request.method === "GET" &&
				(/^\/assets\//.test(url.pathname) ||
					/^\/(?:favicon\.svg|apple-touch-icon\.png)$/.test(url.pathname));
			const formApi =
				/^\/api\/forms\/([a-z0-9][a-z0-9_-]{0,63})\/(entry|disclosures|responses|detached)$/.exec(
					url.pathname,
				);
			const responseApi =
				/^\/api\/responses\/[A-Za-z0-9_-]{16}(?:\/(disclosures|progress|feedback-preview|complete))?$/.exec(
					url.pathname,
				);
			const formAction = formApi?.[2];
			const responseAction = responseApi?.[1];
			const formAllowed =
				formApi &&
				request.method ===
					(formAction === "entry" || formAction === "disclosures" ? "GET" : "POST");
			const responseAllowed =
				responseApi &&
				(responseAction === "progress" ||
				responseAction === "feedback-preview" ||
				responseAction === "complete"
					? request.method === "POST"
					: request.method === "GET" || (!responseAction && request.method === "DELETE"));
			if (url.pathname.startsWith("/embed/")) {
				const id = /^\/embed\/([a-z0-9][a-z0-9_-]{0,63})\/?$/.exec(url.pathname)?.[1];
				if (request.method !== "GET" || !id) return denied();
				const host = await registeredHost(`/f/${id}`);
				if (!host) return denied();
				return new Response(null, {
					status: 302,
					headers: {
						Location: `${url.origin}/f/${id}`,
						"Cache-Control": "private, no-store",
						"Content-Security-Policy": `default-src 'none'; frame-ancestors ${host}; sandbox allow-scripts allow-same-origin allow-forms`,
					},
				});
			}
			if (!publicAsset && !formAllowed && !responseAllowed && !formDocument) return denied();
			if (
				formAllowed &&
				formAction !== "responses" &&
				!(await registeredHost(`/f/${formApi[1]}/stored`))
			)
				return denied();
			if (formDocument && !(await registeredHost(url.pathname))) return denied();
			// Respondents have no account cookie. Do not pass a forged one to app code or
			// allow a response from this origin to create an owner session.
			const headers = new Headers(request.headers);
			headers.delete("Cookie");
			cleanRequest = new Request(request, { headers });
		}
		const nonce = newNonce();
		const response = await finishAnswer(handler.fetch(cleanRequest, { context: { nonce } }));
		// Vite's dev server adds inline scripts of its own for hot reload. Its frame policy
		// still applies even though the production script nonce policy cannot.
		if (import.meta.env.DEV) {
			const dev = new Response(response.body, response);
			if (dev.headers.get("Content-Type")?.startsWith("text/html")) {
				const host = respondent ? await registeredHost(url.pathname) : undefined;
				dev.headers.set(
					"Content-Security-Policy",
					host
						? `frame-ancestors ${host}; sandbox allow-scripts allow-same-origin allow-forms`
						: "frame-ancestors 'none'",
				);
				if (host) dev.headers.delete("X-Frame-Options");
				else dev.headers.set("X-Frame-Options", "DENY");
				dev.headers.set("Cache-Control", "private, no-store");
			}
			if (respondent) {
				dev.headers.delete("Set-Cookie");
				dev.headers.delete("Access-Control-Allow-Origin");
				dev.headers.delete("Access-Control-Allow-Credentials");
			}
			return dev;
		}
		const host =
			respondent && response.headers.get("Content-Type")?.startsWith("text/html")
				? await registeredHost(url.pathname)
				: undefined;
		const secured = withSecurityHeaders(cleanRequest, response, nonce, demoMode(), host);
		if (respondent) {
			secured.headers.delete("Set-Cookie");
			secured.headers.delete("Access-Control-Allow-Origin");
			secured.headers.delete("Access-Control-Allow-Credentials");
		}
		return secured;
	},
	async scheduled() {
		if (!env.DB || !env.BETTER_AUTH_SECRET) return;
		await runSteps(createDb(env.DB), cronSteps());
	},
} satisfies ExportedHandler<Cloudflare.Env>;
