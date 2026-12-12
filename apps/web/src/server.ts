import { env } from "cloudflare:workers";
import handler from "@tanstack/react-start/server-entry";
import { deleteExpiredDemoResponses, demoMode } from "./server/demo";
import { embedFormPath, embedOrigins, exactOrigin, registeredHost } from "./server/embed";
import { newNonce, withSecurityHeaders } from "./server/security-headers";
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

export default {
	async fetch(request) {
		refuseProductionDemoTurnstileTestKeys(env);
		if (!env.DB || !env.BETTER_AUTH_SECRET) return notSetUp();
		const url = new URL(request.url);
		// The machine addresses answer only on the owner origin exactly as BETTER_AUTH_URL
		// configures it — in a single-origin deployment as in a split one, where the respondent
		// origin never serves them. Without the setting there is no owner origin to pin them to.
		if (url.pathname.startsWith("/api/machine/")) {
			const ownerOrigin = exactOrigin(env.BETTER_AUTH_URL);
			if (!ownerOrigin || url.origin !== ownerOrigin) return denied();
		}
		const origins = embedOrigins();
		if (env.FORMS_RESPONDENT_ORIGIN !== undefined && !origins) return denied();
		const respondent = origins && url.origin === origins.respondent;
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
		const response = await handler.fetch(cleanRequest, { context: { nonce } });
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
		// Only the demo may keep its examples; anywhere else a stray trigger changes nothing.
		if (!env.DB || !demoMode()) return;
		await deleteExpiredDemoResponses();
	},
} satisfies ExportedHandler<Cloudflare.Env>;
