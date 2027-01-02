import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { request } from "node:http";
import { join, resolve } from "node:path";
import { convertV4MiniflareOptions, Miniflare, type V4ModuleDefinition } from "miniflare";
import turnstileTestKeys from "../src/lib/turnstile-test-keys.json";

const app = resolve(import.meta.dirname, "..");
const serverDir = join(app, "dist/server");

interface BuiltConfig {
	compatibility_date: string;
	compatibility_flags?: string[];
}

/** One line the Worker wrote to its console. */
export interface WorkerLog {
	level: string;
	message: string;
}

/** Every module of the built Worker. */
function builtModules(): V4ModuleDefinition[] {
	const modules: V4ModuleDefinition[] = [];
	for (const file of readdirSync(serverDir, { recursive: true, encoding: "utf8" })) {
		if (file.endsWith(".js")) modules.push({ type: "ESModule", path: join(serverDir, file) });
	}
	return modules;
}

/**
 * Rate-limit bindings count in fixed minute windows aligned to the wall clock. Exact sequence
 * assertions therefore stay away from the boundary; the sequences they protect take seconds,
 * not the ten seconds of margin here.
 */
export async function waitForRateLimitWindow() {
	const marginMs = 10_000;
	const remainingMs = 60_000 - (Date.now() % 60_000);
	if (remainingMs < marginMs) {
		await new Promise((resolve) => setTimeout(resolve, remainingMs + 100));
	}
}

/** A POST of headers only, on a connection of its own, and the Worker's whole answer to it. */
function answerToHeaders(base: URL, path: string, headers: HeadersInit): Promise<Response> {
	return new Promise((resolve, reject) => {
		const upload = request(
			new URL(path, base),
			{ method: "POST", headers: Object.fromEntries(new Headers(headers)), agent: false },
			(response) => {
				const chunks: Buffer[] = [];
				response.on("error", reject);
				response.on("data", (chunk: Buffer) => chunks.push(chunk));
				response.on("end", () => {
					resolve(new Response(Buffer.concat(chunks), { status: response.statusCode }));
					upload.destroy();
				});
			},
		);
		upload.on("error", reject);
		upload.setTimeout(5_000, () => upload.destroy(new Error("No response to upload headers")));
		upload.flushHeaders();
	});
}

/**
 * The built Worker in workerd, as deployed, with its D1 database migrated and no network: every
 * outbound request fails, and Forms makes none. Requests go in through `fetch`.
 */
export async function startForms({
	origin = "https://forms.test",
	startsPerMinute = 10_000,
	detachedPerMinute = 10_000,
	senderStartsPerMinute = 10_000,
	senderDetachedPerMinute = 10_000,
	savesPerMinute = 10_000,
	triesPerMinute = 10_000,
	sendersPerMinute = 10_000,
	settings = {},
}: {
	origin?: string;
	/** The ceilings on the two open addresses. High unless a test is about them. */
	startsPerMinute?: number;
	detachedPerMinute?: number;
	/** How many starts or detached sends one network gets a minute. */
	senderStartsPerMinute?: number;
	senderDetachedPerMinute?: number;
	/** How many saves one response gets a minute. */
	savesPerMinute?: number;
	/** How many tries at signing in or up one address gets a minute. */
	triesPerMinute?: number;
	/** How many requests to the accounts' addresses one network address gets a minute. */
	sendersPerMinute?: number;
	/** Other settings, such as `SIGN_UP_ALLOW`. */
	settings?: Record<string, string>;
} = {}) {
	const config = JSON.parse(readFileSync(join(serverDir, "wrangler.json"), "utf8")) as BuiltConfig;
	const logs: WorkerLog[] = [];
	const secret = randomBytes(32).toString("base64url");
	const outbound: string[] = [];
	// Miniflare 5 still takes its documented v4 options through this converter.
	const mf = new Miniflare(
		convertV4MiniflareOptions({
			handleStructuredLogs: (log) => {
				logs.push(log);
			},
			unsafeTriggerHandlers: true,
			workers: [
				{
					name: "forms",
					modules: builtModules(),
					modulesRoot: serverDir,
					compatibilityDate: config.compatibility_date,
					compatibilityFlags: config.compatibility_flags,
					bindings: {
						BETTER_AUTH_SECRET: secret,
						BETTER_AUTH_URL: origin,
						// The made-up forms in examples/ are what the tests answer.
						FORMS_EXAMPLES: "1",
						...settings,
					},
					d1Databases: { DB: "forms-test" },
					ratelimits: {
						START_LIMIT: { namespace_id: "1", simple: { limit: startsPerMinute, period: 60 } },
						DETACHED_LIMIT: {
							namespace_id: "2",
							simple: { limit: detachedPerMinute, period: 60 },
						},
						SAVE_LIMIT: { namespace_id: "5", simple: { limit: savesPerMinute, period: 60 } },
						START_SENDER_LIMIT: {
							namespace_id: "6",
							simple: { limit: senderStartsPerMinute, period: 60 },
						},
						DETACHED_SENDER_LIMIT: {
							namespace_id: "7",
							simple: { limit: senderDetachedPerMinute, period: 60 },
						},
						AUTH_LIMIT: { namespace_id: "3", simple: { limit: triesPerMinute, period: 60 } },
						AUTH_SENDER_LIMIT: {
							namespace_id: "4",
							simple: { limit: sendersPerMinute, period: 60 },
						},
					},
					outboundService: async (request: Request) => {
						outbound.push(request.url);
						if (request.url === "https://challenges.cloudflare.com/turnstile/v0/siteverify") {
							const sent = new URLSearchParams(await request.text());
							const secret = settings.TURNSTILE_SECRET_KEY;
							const token = sent.get("response");
							if (sent.get("secret") === turnstileTestKeys.alwaysFail.secretKey) {
								return Response.json({ success: false, "error-codes": ["invalid-input-response"] });
							}
							if (sent.get("secret") === turnstileTestKeys.timeoutOrDuplicate.secretKey) {
								return Response.json({ success: false, "error-codes": ["timeout-or-duplicate"] });
							}
							if (sent.get("secret") === turnstileTestKeys.alwaysPass.secretKey) {
								// Cloudflare still requires the browser's dummy token; only then does this
								// secret return its actionless example.com success.
								return Response.json({
									success: token === "XXXX.DUMMY.TOKEN.XXXX",
									hostname: "example.com",
								});
							}
							const checked =
								secret !== undefined && sent.get("secret") === secret && token !== "wrong-token";
							let hostname = settings.TURNSTILE_HOSTNAME;
							if (token === "wrong-hostname-token") hostname = "other.example.test";
							if (token === "respondent-hostname-token" && settings.FORMS_RESPONDENT_ORIGIN)
								hostname = new URL(settings.FORMS_RESPONDENT_ORIGIN).hostname;
							return Response.json({
								success: checked,
								action: token === "wrong-action-token" ? "other-action" : "start-response",
								hostname,
							});
						}
						return new Response("Outbound requests are blocked in this test", { status: 502 });
					},
				},
			],
		}),
	);

	const db = await mf.getD1Database("DB");
	const migrations = join(app, "migrations");
	for (const file of readdirSync(migrations)
		.filter((name) => name.endsWith(".sql"))
		.sort()) {
		const statements = readFileSync(join(migrations, file), "utf8")
			.split("--> statement-breakpoint")
			.map((statement) => statement.trim())
			.filter(Boolean);
		await db.batch(statements.map((statement) => db.prepare(statement)));
	}

	return {
		/** A request to the Worker. Redirects are returned, not followed. */
		async fetch(path: string, init: RequestInit = {}): Promise<Response> {
			const response = await mf.dispatchFetch(new URL(path, origin), {
				method: init.method,
				headers: [...new Headers(init.headers)],
				body: init.body as string | ReadableStream<Uint8Array> | undefined,
				duplex: "half",
				redirect: "manual",
			});
			const headers = new Headers();
			for (const [name, value] of response.headers) {
				if (name !== "set-cookie") headers.append(name, value);
			}
			for (const cookie of response.headers.getSetCookie()) headers.append("set-cookie", cookie);
			const empty = response.status === 204 || response.status === 304;
			return new Response(empty ? null : await response.arrayBuffer(), {
				status: response.status,
				headers,
			});
		},
		/** Sends the headers of an upload and waits for the Worker's response before its body. */
		async postHeaders(path: string, headers: HeadersInit): Promise<number> {
			return (await answerToHeaders(await mf.ready, path, headers)).status;
		},
		/**
		 * The answer to an upload the Worker refuses by its announced size. The headers say how long
		 * `body` is and the body stays here: Node would still be uploading it when the refusal comes
		 * back, and the connection it breaks then fails this request or the next one.
		 */
		async refusedUpload(path: string, headers: HeadersInit, body: string): Promise<Response> {
			const announced = new Headers(headers);
			announced.set("Content-Length", String(Buffer.byteLength(body)));
			return answerToHeaders(await mf.ready, path, announced);
		},
		/** The D1 database, for looking at what was stored. */
		db,
		/** Everything the Worker has logged so far, oldest first. */
		logs,
		/** URLs the Worker tried to fetch from outside. */
		outbound,
		/** Runs the Worker's scheduled handler once, as its cron does. */
		async scheduled(time = Date.now()): Promise<void> {
			const response = await mf.dispatchFetch(
				new URL(`/cdn-cgi/local/scheduled?time=${time}&cron=0%20*%20*%20*%20*`, origin),
				{ method: "POST" },
			);
			if (response.status !== 200) throw new Error(`The scheduled run failed: ${response.status}`);
		},
		dispose: () => mf.dispose(),
	};
}

export type Forms = Awaited<ReturnType<typeof startForms>>;
