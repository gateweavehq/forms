import { env } from "cloudflare:workers";
import handler from "@tanstack/react-start/server-entry";
import { deleteExpiredDemoResponses, demoMode } from "./server/demo";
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

export default {
	async fetch(request) {
		refuseProductionDemoTurnstileTestKeys(env);
		if (!env.DB || !env.BETTER_AUTH_SECRET) return notSetUp();
		const nonce = newNonce();
		const response = await handler.fetch(request, { context: { nonce } });
		// Vite's dev server adds inline scripts of its own for hot reload, which have no nonce.
		if (import.meta.env.DEV) return response;
		return withSecurityHeaders(request, response, nonce, demoMode());
	},
	async scheduled() {
		// Only the demo may keep its examples; anywhere else a stray trigger changes nothing.
		if (!env.DB || !demoMode()) return;
		await deleteExpiredDemoResponses();
	},
} satisfies ExportedHandler<Cloudflare.Env>;
